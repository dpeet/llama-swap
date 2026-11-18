package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/mostlygeek/llama-swap/internal/logmon"
	"github.com/mostlygeek/llama-swap/internal/swaputil"
)

// routerAPIURLEnv names the env var holding router-next's base URL. It is an
// env var rather than a config key for the same reason as rgAPIURLEnv.
const routerAPIURLEnv = "LLAMA_SWAP_ROUTER_API_URL"

// defaultRouterAPIURL is router-next's loopback listener, used when
// LLAMA_SWAP_ROUTER_API_URL is unset, because the Models page's load button has
// no other path to load a model once the tailnet exposes only the UI and /api.
const defaultRouterAPIURL = "http://127.0.0.1:8110"

// routerAPIPrefix is the fork's route prefix; the rest of the path maps onto
// router-next's /v1, so /api/router/bringup is /v1/bringup there.
const routerAPIPrefix = "/api/router"

// routerResponseHeaderTimeout bounds one call. A warmup bring-up answers
// within router-next's 2 s refusal wait (REFUSAL_WAIT_S) and a poll at once,
// so a minute is generous while still failing a hung router.
const routerResponseHeaderTimeout = time.Minute

// routerUserAgent names the caller to router-next, which takes the program
// from the User-Agent; a forwarded browser UA would log every page load as
// "mozilla".
const routerUserAgent = "llama-swap-ui"

// newRouterProxy reverse-proxies the Models page's bring-up calls to
// router-next. router-next refuses (403) a bring-up carrying Origin or a
// non-JSON content type, because a browser page must not start capacity; this
// server-side hop is the deliberate exception, so it drops Origin, sets the
// JSON content type and marks the call attended. Identity is the viewer's
// Tailscale-User-Login, which tailscale serve injects; without one
// router-next answers 401 no_identity.
func newRouterProxy(target string, logger *logmon.Monitor) (http.Handler, error) {
	u, err := url.Parse(target)
	if err != nil {
		return nil, fmt.Errorf("parsing %s: %w", routerAPIURLEnv, err)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("%s must be an http(s) URL with a host, got %q", routerAPIURLEnv, target)
	}
	basePath := strings.TrimRight(u.Path, "/")

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = routerResponseHeaderTimeout

	return &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(u)
			r.Out.Host = r.Out.URL.Host
			r.Out.URL.Path = basePath + "/v1" + strings.TrimPrefix(r.In.URL.Path, routerAPIPrefix)
			r.Out.URL.RawPath = ""
			r.Out.URL.RawQuery = ""

			h := r.Out.Header
			// Set always (Del when empty), so the login is only ever the viewer's.
			h.Del("Tailscale-User-Login")
			if login := strings.TrimSpace(r.In.Header.Get("Tailscale-User-Login")); login != "" {
				h.Set("Tailscale-User-Login", login)
			}
			h.Del("Origin")
			h.Del("Referer")
			h.Del("Cookie")
			h.Del("Authorization")
			h.Set("User-Agent", routerUserAgent)
			h.Set("X-Attended", "true")
			if r.In.Method == http.MethodPost {
				h.Set("Content-Type", "application/json")
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				logger.Debugf("router proxy: request cancelled: %v", err)
			} else {
				logger.Warnf("router proxy error: %v", err)
			}
			if swaputil.MarkClientClosed(w, r) || swaputil.ResponseStarted(w) {
				return
			}
			writeRGError(w, http.StatusBadGateway, "router_unreachable", err.Error())
		},
	}, nil
}

// handleRouterBringup proxies POST /api/router/bringup and
// GET /api/router/bringup/{adapter}/{ref} to router-next.
func (s *Server) handleRouterBringup(w http.ResponseWriter, r *http.Request) {
	s.routerProxy.ServeHTTP(w, r)
}
