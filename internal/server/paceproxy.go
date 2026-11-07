// This file mirrors rgproxy.go (patch #11); port fixes both ways.

package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/mostlygeek/llama-swap/internal/logmon"
	"github.com/mostlygeek/llama-swap/internal/swaputil"
)

// paceAPIURLEnv names the env var holding pace-api's base URL. It is an env
// var rather than a config key because a config key needs a schema entry and a
// KB guide, and this fork-only proxy has neither.
const paceAPIURLEnv = "LLAMA_SWAP_PACE_API_URL"

// paceTokenFileEnv names the env var holding the path of pace-api's API token
// file. pace-api's POST /api/pace/grab and /release need that token in
// X-Pace-Token, so the proxy injects it server-side and it never reaches a
// browser. Unset means no token header is sent (GETs need none).
const paceTokenFileEnv = "LLAMA_SWAP_PACE_API_TOKEN_FILE"

// paceTokenHeader is the header pace-api reads the API token from.
const paceTokenHeader = "X-Pace-Token"

// paceResponseHeaderTimeout is 12 minutes because a grab is pace-hold.sh submit
// (300 s, SUBMIT_TIMEOUT_S) behind a grab lock that serializes concurrent
// grabs, so a second concurrent grab can wait 300 s and then run 300 s
// (≈ 600 s), plus margin; a release is pace.sh down (300 s) + pace-hold.sh
// release (180 s) = 480 s. Timing out first makes the page report a failure for
// an action that still completes server-side. tailscale serve may impose its
// own limit (not verified).
const paceResponseHeaderTimeout = 12 * time.Minute

// paceClientHeader carries the requester identity that swap-start logs
// ("ts:<login>", "xff:<ip>" or "ip:<host>") to pace-api, so a hold records who
// grabbed it. It is X-Pace-Client, not RG's X-Llama-Swap-Client, because
// pace-api reads only this name. The proxy derives it rather than relying on
// pace-api to read Tailscale-User-Login, because pace-api only ever sees
// llama-swap's loopback peer and ReverseProxy's Rewrite drops X-Forwarded-For.
const paceClientHeader = "X-Pace-Client"

// newPACEProxy reverse-proxies to pace-api, the host daemon that fronts the
// PACE Phoenix GPUs. The request path passes through unchanged, so
// /api/pace/overview here is /api/pace/overview there. Unreachable backends
// answer 502 pace_api_unreachable, which the PACE GPUs page renders as its
// error state.
func newPACEProxy(target string, logger *logmon.Monitor) (http.Handler, error) {
	u, err := url.Parse(target)
	if err != nil {
		return nil, fmt.Errorf("parsing %s: %w", paceAPIURLEnv, err)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("%s must be an http(s) URL with a host, got %q", paceAPIURLEnv, target)
	}

	// Read once at startup. A set-but-unreadable or empty token file degrades
	// to 503 pace_token_unavailable instead of failing construction, because
	// an optional page must not crash-loop the whole front door on restart.
	// A malformed URL above still fails, since it is static deploy text.
	token := ""
	if tokenFile := os.Getenv(paceTokenFileEnv); tokenFile != "" {
		raw, err := os.ReadFile(tokenFile)
		if err != nil {
			logger.Errorf("pace-api proxy disabled: reading %s: %v", paceTokenFileEnv, err)
			return paceTokenUnavailableHandler(err.Error()), nil
		}
		token = strings.TrimSpace(string(raw))
		if token == "" {
			logger.Errorf("pace-api proxy disabled: %s file %q is empty", paceTokenFileEnv, tokenFile)
			return paceTokenUnavailableHandler(fmt.Sprintf("%s file is empty", paceTokenFileEnv)), nil
		}
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = paceResponseHeaderTimeout

	return &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(u)
			r.Out.Host = r.Out.URL.Host
			// Set always (Del when empty), so a caller can't supply its own.
			if client := swaputil.RequesterFrom(r.In).Client; client != "" {
				r.Out.Header.Set(paceClientHeader, client)
			} else {
				r.Out.Header.Del(paceClientHeader)
			}
			// Always drop a caller's token; send ours only when configured.
			r.Out.Header.Del(paceTokenHeader)
			if token != "" {
				r.Out.Header.Set(paceTokenHeader, token)
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// A cancelled request is not a pace-api failure, so keep it out of
			// the warning stream, as the peer proxy does.
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				logger.Debugf("pace-api proxy: request cancelled: %v", err)
			} else {
				logger.Warnf("pace-api proxy error: %v", err)
			}
			if swaputil.MarkClientClosed(w, r) || swaputil.ResponseStarted(w) {
				return
			}
			writePACEError(w, http.StatusBadGateway, "pace_api_unreachable", err.Error())
		},
	}, nil
}

// writePACEError writes the {"error", "detail"} shape the PACE page reads. It
// copies writeRGError so patch #11 stays untouched; fold the two at a third
// proxy.
func writePACEError(w http.ResponseWriter, status int, code, detail string) {
	body := map[string]string{"error": code}
	if detail != "" {
		body["detail"] = detail
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// paceTokenUnavailableHandler answers every /api/pace/* request with 503
// pace_token_unavailable. The PACE page treats any non-404 health status as
// configured-with-error, so it shows the error state.
func paceTokenUnavailableHandler(detail string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writePACEError(w, http.StatusServiceUnavailable, "pace_token_unavailable", detail)
	})
}

// handlePACE proxies /api/pace/* to pace-api, or answers 404
// pace_api_not_configured when LLAMA_SWAP_PACE_API_URL is unset.
func (s *Server) handlePACE(w http.ResponseWriter, r *http.Request) {
	if s.paceProxy == nil {
		writePACEError(w, http.StatusNotFound, "pace_api_not_configured", paceAPIURLEnv+" is not set")
		return
	}
	s.paceProxy.ServeHTTP(w, r)
}
