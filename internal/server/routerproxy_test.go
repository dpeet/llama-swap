package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mostlygeek/llama-swap/internal/logmon"
)

// newRouterTestServer wires a Server whose router-next proxy points at target.
func newRouterTestServer(t *testing.T, target string) *Server {
	t.Helper()
	s := newTestServer(newStubRouter(nil, ""), newStubRouter(nil, ""))
	var buf bytes.Buffer
	proxy, err := newRouterProxy(target, logmon.NewWriter(&buf))
	if err != nil {
		t.Fatalf("newRouterProxy: %v", err)
	}
	s.routerProxy = proxy
	return s
}

func TestRouterProxy_BringupPostRewritesPathAndHeaders(t *testing.T) {
	var got *http.Request
	var gotBody string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Clone(r.Context())
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusAccepted)
		w.Write([]byte(`{"status":"starting","poll":"/v1/bringup/llama-swap/m"}`))
	}))
	defer backend.Close()

	s := newRouterTestServer(t, backend.URL)
	req := httptest.NewRequest(http.MethodPost, "/api/router/bringup?x=1", strings.NewReader(`{"target":"m"}`))
	req.Header.Set("Content-Type", "text/plain")
	req.Header.Set("Origin", "https://rsch-ipat-d06.tailcfe95.ts.net")
	req.Header.Set("Tailscale-User-Login", " viewer@example.com ")
	req.Header.Set("X-Attended", "false")
	req.Header.Set("User-Agent", "Mozilla/5.0")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)

	if w.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body %s", w.Code, w.Body.String())
	}
	if got.Method != http.MethodPost || got.URL.Path != "/v1/bringup" || got.URL.RawQuery != "" {
		t.Errorf("backend saw %s %s?%s", got.Method, got.URL.Path, got.URL.RawQuery)
	}
	if gotBody != `{"target":"m"}` {
		t.Errorf("body = %q", gotBody)
	}
	want := map[string]string{
		"Origin":               "",
		"Content-Type":         "application/json",
		"Tailscale-User-Login": "viewer@example.com",
		"X-Attended":           "true",
		"User-Agent":           routerUserAgent,
	}
	for k, v := range want {
		if g := got.Header.Get(k); g != v {
			t.Errorf("header %s = %q, want %q", k, g, v)
		}
	}
}

func TestRouterProxy_PollMapsPathAndDropsSpoofedLogin(t *testing.T) {
	var gotPath string
	var gotLogin []string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotLogin = r.URL.Path, r.Header.Values("Tailscale-User-Login")
		w.Write([]byte(`{"status":"serving"}`))
	}))
	defer backend.Close()

	s := newRouterTestServer(t, backend.URL+"/base/")
	req := httptest.NewRequest(http.MethodGet, "/api/router/bringup/llama-swap/swift-flash-next-vllm", nil)
	req.Header.Set("Tailscale-User-Login", "   ")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
	if gotPath != "/base/v1/bringup/llama-swap/swift-flash-next-vllm" {
		t.Errorf("backend path = %q", gotPath)
	}
	if len(gotLogin) != 0 {
		t.Errorf("blank login forwarded as %q", gotLogin)
	}
}

func TestRouterProxy_OnlyBringupRoutes(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected backend call %s %s", r.Method, r.URL.Path)
	}))
	defer backend.Close()

	s := newRouterTestServer(t, backend.URL)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/router/bringup"},
		{http.MethodPost, "/api/router/bringup/llama-swap/m"},
		{http.MethodPost, "/api/router/chat/completions"},
	} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}")))
		if w.Code < 400 {
			t.Errorf("%s %s = %d, want an error", tc.method, tc.path, w.Code)
		}
	}
}

func TestRouterProxy_UnreachableAnswers502(t *testing.T) {
	backend := httptest.NewServer(http.NotFoundHandler())
	url := backend.URL
	backend.Close()

	s := newRouterTestServer(t, url)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/router/bringup", strings.NewReader(`{"target":"m"}`)))

	if w.Code != http.StatusBadGateway {
		t.Fatalf("status = %d", w.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body["error"] != "router_unreachable" {
		t.Errorf("body = %s (%v)", w.Body.String(), err)
	}
}

func TestRouterProxy_RejectsBadURL(t *testing.T) {
	if _, err := newRouterProxy("127.0.0.1:8110", logmon.NewWriter(io.Discard)); err == nil {
		t.Error("want an error for a URL without a scheme")
	}
}
