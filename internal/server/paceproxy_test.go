// This file mirrors rgproxy_test.go (patch #11); port fixes both ways.

package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mostlygeek/llama-swap/internal/logmon"
)

// newPACETestServer wires a Server whose pace-api proxy points at target.
func newPACETestServer(t *testing.T, target string) *Server {
	s, _ := newPACETestServerWithLog(t, target)
	return s
}

// newPACETestServerWithLog also returns the buffer the proxy logger writes to.
func newPACETestServerWithLog(t *testing.T, target string) (*Server, *bytes.Buffer) {
	t.Helper()
	s := newTestServer(newStubRouter(nil, ""), newStubRouter(nil, ""))
	var buf bytes.Buffer
	proxy, err := newPACEProxy(target, logmon.NewWriter(&buf))
	if err != nil {
		t.Fatalf("newPACEProxy: %v", err)
	}
	s.paceProxy = proxy
	return s, &buf
}

func TestPACEProxy_GetPathAndQueryPassThrough(t *testing.T) {
	var gotPath, gotQuery string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotQuery = r.URL.Path, r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()

	s := newPACETestServer(t, backend.URL)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/pace/overview?fresh=1&x=a%20b", nil))

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", w.Code, w.Body.String())
	}
	if gotPath != "/api/pace/overview" || gotQuery != "fresh=1&x=a%20b" {
		t.Errorf("backend saw path %q query %q", gotPath, gotQuery)
	}
	if w.Body.String() != `{"ok":true}` {
		t.Errorf("body = %q", w.Body.String())
	}
}

func TestPACEProxy_PostBodyOriginAndContentTypePassThrough(t *testing.T) {
	var gotBody, gotOrigin, gotContentType, gotMethod string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		gotBody, gotOrigin, gotContentType, gotMethod = string(b), r.Header.Get("Origin"), r.Header.Get("Content-Type"), r.Method
		w.WriteHeader(http.StatusAccepted)
		w.Write([]byte(`{"status":"placed"}`))
	}))
	defer backend.Close()

	s := newPACETestServer(t, backend.URL)
	req := httptest.NewRequest(http.MethodPost, "/api/pace/grab", strings.NewReader(`{"profile":"nemotron-super-vl-rtxpro","qos":"embers","duration":"2h","caller":"page"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://rsch-ipat-d06.tailcfe95.ts.net")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)

	if w.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want the backend's 202", w.Code)
	}
	if gotMethod != http.MethodPost || gotBody != `{"profile":"nemotron-super-vl-rtxpro","qos":"embers","duration":"2h","caller":"page"}` {
		t.Errorf("backend saw %s body %q", gotMethod, gotBody)
	}
	if gotOrigin != "https://rsch-ipat-d06.tailcfe95.ts.net" || gotContentType != "application/json" {
		t.Errorf("backend saw Origin %q Content-Type %q", gotOrigin, gotContentType)
	}
}

func TestPACEProxy_ForwardsRequesterIdentity(t *testing.T) {
	var got string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Literal, not paceClientHeader, because pace-api reads exactly this name.
		got = r.Header.Get("X-Pace-Client")
		w.Write([]byte(`{}`))
	}))
	defer backend.Close()
	s := newPACETestServer(t, backend.URL)

	cases := []struct {
		name    string
		headers map[string]string
		want    string
	}{
		{"tailscale login", map[string]string{"Tailscale-User-Login": "dpeet@github"}, "ts:dpeet@github"},
		// httptest.NewRequest's peer is 192.0.2.1:1234
		{"peer address", nil, "ip:192.0.2.1"},
		{"caller-supplied header is replaced", map[string]string{"X-Pace-Client": "ts:someone@else"}, "ip:192.0.2.1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/pace/overview", nil)
			for k, v := range tc.headers {
				req.Header.Set(k, v)
			}
			s.ServeHTTP(httptest.NewRecorder(), req)
			if got != tc.want {
				t.Errorf("pace-api saw %s %q, want %q", paceClientHeader, got, tc.want)
			}
		})
	}
}

func TestPACEProxy_BackendClosedReturns502JSON(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	url := backend.URL
	backend.Close()

	s, logBuf := newPACETestServerWithLog(t, url)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/pace/overview", nil))

	if !strings.Contains(logBuf.String(), "pace-api proxy error") {
		t.Errorf("proxy error was not logged, log = %q", logBuf.String())
	}
	if w.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", w.Code)
	}
	var got map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal %q: %v", w.Body.String(), err)
	}
	if got["error"] != "pace_api_unreachable" || got["detail"] == "" {
		t.Errorf("body = %v", got)
	}
}

func TestPACEProxy_UnconfiguredReturns404JSON(t *testing.T) {
	s := newTestServer(newStubRouter(nil, ""), newStubRouter(nil, ""))
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/pace/overview", nil))

	if w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", w.Code)
	}
	var got map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal %q: %v", w.Body.String(), err)
	}
	if got["error"] != "pace_api_not_configured" {
		t.Errorf("body = %v", got)
	}
}

func TestPACEProxy_RejectsUnusableTarget(t *testing.T) {
	for _, target := range []string{"127.0.0.1:8121", "ftp://x", "http://", "http://a b"} {
		if _, err := newPACEProxy(target, logmon.NewWriter(io.Discard)); err == nil {
			t.Errorf("newPACEProxy(%q) succeeded, want an error", target)
		}
	}
}

func TestPACEProxy_HeaderTimeoutCoversPACEAPIBounds(t *testing.T) {
	h, err := newPACEProxy("http://127.0.0.1:1", logmon.NewWriter(io.Discard))
	if err != nil {
		t.Fatalf("newPACEProxy: %v", err)
	}
	got := h.(*httputil.ReverseProxy).Transport.(*http.Transport).ResponseHeaderTimeout
	// pace-api's slowest answer is a second concurrent grab: the grab lock wait
	// (300 s) + pace-hold.sh submit (300 s), plus margin; that also covers a
	// release, pace.sh down (300 s) + pace-hold.sh release (180 s) = 480 s.
	if got < 11*time.Minute {
		t.Errorf("ResponseHeaderTimeout = %v, want >= 11m", got)
	}
}

// TestPACEProxy_RoutedThroughServerMux builds the Server's own mux (routes())
// and checks every method and a nested path reach pace-api, and that the RG
// route does not swallow /api/pace, so a dropped or narrowed mux.Handle fails
// here rather than only in the browser.
func TestPACEProxy_RoutedThroughServerMux(t *testing.T) {
	var seen []string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()

	s := newPACETestServer(t, backend.URL)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/pace/overview"},
		{http.MethodGet, "/api/pace/health"},
		{http.MethodGet, "/api/pace/bringup/15001388"},
		{http.MethodPost, "/api/pace/grab"},
		{http.MethodPost, "/api/pace/release"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if w.Code != http.StatusOK || w.Body.String() != `{"ok":true}` {
			t.Errorf("%s %s: status %d body %q, want the backend's answer", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
	if len(seen) != 5 || seen[2] != "GET /api/pace/bringup/15001388" || seen[4] != "POST /api/pace/release" {
		t.Errorf("backend saw %v", seen)
	}

	// The RG route answers its own not-configured error, never pace-api's.
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/rg/overview", nil))
	if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "rg_api_not_configured") {
		t.Errorf("/api/rg/overview: status %d body %q", w.Code, w.Body.String())
	}
	if len(seen) != 5 {
		t.Errorf("an /api/rg request reached pace-api: %v", seen)
	}
}

// writePACETokenFile writes content to a temp file and points the token env var at it.
func writePACETokenFile(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "api-token")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(paceTokenFileEnv, path)
	return path
}

func TestPACEProxy_InjectsTokenFromFile(t *testing.T) {
	var got string
	var seen bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Literal, not paceTokenHeader, because pace-api reads exactly this name.
		got = r.Header.Get("X-Pace-Token")
		_, seen = r.Header["X-Pace-Token"]
		w.Write([]byte(`{}`))
	}))
	defer backend.Close()

	t.Run("file token is sent trimmed and replaces a client token", func(t *testing.T) {
		writePACETokenFile(t, "  secret-token\n")
		s := newPACETestServer(t, backend.URL)
		for _, client := range []string{"", "forged"} {
			got, seen = "", false
			req := httptest.NewRequest(http.MethodPost, "/api/pace/grab", strings.NewReader(`{}`))
			if client != "" {
				req.Header.Set("X-Pace-Token", client)
			}
			s.ServeHTTP(httptest.NewRecorder(), req)
			if got != "secret-token" {
				t.Errorf("client token %q: backend saw %q, want secret-token", client, got)
			}
		}
	})

	t.Run("no file configured strips a client token", func(t *testing.T) {
		t.Setenv(paceTokenFileEnv, "") // an ambient file must not leak in
		s := newPACETestServer(t, backend.URL)
		got, seen = "", false
		req := httptest.NewRequest(http.MethodPost, "/api/pace/grab", strings.NewReader(`{}`))
		req.Header.Set("X-Pace-Token", "forged")
		s.ServeHTTP(httptest.NewRecorder(), req)
		if seen {
			t.Errorf("backend saw X-Pace-Token %q, want none", got)
		}
	})
}

func TestPACEProxy_TokenFileErrors(t *testing.T) {
	check := func(t *testing.T) {
		s, buf := newPACETestServerWithLog(t, "http://127.0.0.1:1")
		for _, path := range []string{"/api/pace/health", "/api/pace/overview"} {
			w := httptest.NewRecorder()
			s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			if w.Code != http.StatusServiceUnavailable {
				t.Errorf("GET %s: status %d, want 503", path, w.Code)
			}
			var got map[string]string
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatalf("unmarshal %q: %v", w.Body.String(), err)
			}
			if got["error"] != "pace_token_unavailable" {
				t.Errorf("GET %s: body = %v", path, got)
			}
		}
		if !strings.Contains(buf.String(), "pace-api proxy disabled") {
			t.Errorf("want one logged reason, got %q", buf.String())
		}
	}
	t.Run("missing file", func(t *testing.T) {
		t.Setenv(paceTokenFileEnv, filepath.Join(t.TempDir(), "absent"))
		check(t)
	})
	t.Run("empty file", func(t *testing.T) {
		writePACETokenFile(t, " \n")
		check(t)
	})
}
