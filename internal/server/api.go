package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/mostlygeek/llama-swap/internal/config"
	"github.com/mostlygeek/llama-swap/internal/event"
	"github.com/mostlygeek/llama-swap/internal/hint"
	"github.com/mostlygeek/llama-swap/internal/process"
	"github.com/mostlygeek/llama-swap/internal/swaputil"
)

// modelRecord is one entry in the OpenAI-compatible /v1/models listing.
type modelRecord struct {
	ID                  string         `json:"id"`
	Object              string         `json:"object"`
	Created             int64          `json:"created"`
	OwnedBy             string         `json:"owned_by"`
	Name                string         `json:"name,omitempty"`
	Description         string         `json:"description,omitempty"`
	Architecture        map[string]any `json:"architecture,omitempty"`
	Capabilities        map[string]any `json:"capabilities,omitempty"`
	SupportedParameters []string       `json:"supported_parameters,omitempty"`
	ContextLength       int            `json:"context_length,omitempty"`
	ContextWindow       int            `json:"context_window,omitempty"`
	Meta                map[string]any `json:"meta,omitempty"`
	// Status is the lifecycle state of a process llama-swap manages. Peer
	// models have none, so it is omitted for them.
	Status map[string]any `json:"status,omitempty"`
}

// renderCapabilities converts a model's capabilities config into additional
// /v1/models fields. Returns zero values when caps.Empty() is true.
func renderCapabilities(caps config.ModelCapConfig) (arch map[string]any, capsMap map[string]any, params []string, ctxLen int) {
	if caps.Empty() {
		return
	}

	hasIn := len(caps.In) > 0
	hasOut := len(caps.Out) > 0

	if hasIn || hasOut {
		arch = make(map[string]any)
	}
	if hasIn {
		arch["input_modalities"] = caps.In
	}
	if hasOut {
		arch["output_modalities"] = caps.Out
	}
	if hasIn && hasOut {
		arch["modality"] = strings.Join(caps.In, "+") + "->" + strings.Join(caps.Out, "+")
	}

	// Build capabilities map only if there's something to put in it.
	if hasIn || hasOut || caps.Tools || caps.Reranker || caps.Embeddings {
		capsMap = make(map[string]any)
	}

	if hasIn {
		if contains(caps.In, "image") {
			capsMap["vision"] = true
		}
	}
	if hasOut && contains(caps.Out, "decisions") {
		capsMap["decisions"] = true
	}
	if hasIn && hasOut {
		if contains(caps.In, "audio") && contains(caps.Out, "text") {
			capsMap["audio_transcriptions"] = true
		}
		if contains(caps.In, "text") && contains(caps.Out, "audio") {
			capsMap["audio_speech"] = true
		}
		if contains(caps.In, "text") && contains(caps.Out, "image") {
			capsMap["image_generation"] = true
		}
		if contains(caps.In, "image") && contains(caps.Out, "image") {
			capsMap["image_to_image"] = true
		}
	}

	if caps.Tools {
		capsMap["function_calling"] = true
		params = []string{"tools", "tool_choice"}
	}

	if caps.Reranker {
		capsMap["reranker"] = true
	}

	if caps.Embeddings {
		capsMap["embeddings"] = true
	}

	if caps.Context > 0 {
		ctxLen = caps.Context
	}

	return
}

// contains reports whether s is present in ss.
func contains(ss []string, s string) bool {
	for _, v := range ss {
		if v == s {
			return true
		}
	}
	return false
}

// handleListModels serves the OpenAI-compatible model listing: local models
// (with optional aliases) plus peer models.
func (s *Server) handleListModels(w http.ResponseWriter, r *http.Request) {
	created := time.Now().Unix()
	data := make([]modelRecord, 0, len(s.cfg.Models)+len(s.cfg.Selectors))
	running := s.local.RunningModels()
	modelIDs := make(map[string]struct{})

	modelStatus := func(id string) string {
		if _, ok := running[id]; ok {
			return "loaded"
		}
		return "unloaded"
	}

	newRecord := func(
		id, name, description string,
		metadata map[string]any,
		caps config.ModelCapConfig,
		status string,
		internalMetadata map[string]any,
	) modelRecord {
		rec := modelRecord{
			ID:          id,
			Object:      "model",
			Created:     created,
			OwnedBy:     "llama-swap",
			Name:        strings.TrimSpace(name),
			Description: strings.TrimSpace(description),
		}
		if status != "" {
			rec.Status = map[string]any{"value": status}
		}
		rec.Architecture, rec.Capabilities, rec.SupportedParameters, rec.ContextLength = renderCapabilities(caps)
		// context_window mirrors context_length for OpenAI-compatible gateways
		// (e.g. Bifrost) that read the context size from this field name.
		rec.ContextWindow = rec.ContextLength
		// Custom metadata is nested under meta.llamaswap, so its keys never
		// collide with the top-level fields rendered from capabilities and is
		// passed through as configured.
		llamaSwapMetadata := make(map[string]any, len(metadata)+len(internalMetadata))
		for key, value := range metadata {
			llamaSwapMetadata[key] = value
		}
		for key, value := range internalMetadata {
			llamaSwapMetadata[key] = value
		}
		if len(llamaSwapMetadata) > 0 || rec.ContextLength > 0 {
			rec.Meta = make(map[string]any)
			if len(llamaSwapMetadata) > 0 {
				rec.Meta["llamaswap"] = llamaSwapMetadata
			}
			if rec.ContextLength > 0 {
				rec.Meta["n_ctx"] = rec.ContextLength
			}
		}
		return rec
	}

	for id, mc := range s.cfg.Models {
		modelIDs[id] = struct{}{}
		for _, alias := range mc.Aliases {
			modelIDs[alias] = struct{}{}
		}

		if mc.Unlisted {
			continue
		}
		status := modelStatus(id)
		internalMetadata := map[string]any{"type": "model"}
		if len(mc.Aliases) > 0 {
			internalMetadata["aliases"] = mc.Aliases
		}
		// Resolved once and reused for the aliases, which describe the same
		// upstream and must not disagree with the model they point at.
		caps := s.resolveCapabilities(r.Context(), id, mc)
		upstream := s.localUpstream(r.Context(), id, mc)
		if upstream != hint.Unknown {
			internalMetadata["upstream"] = string(upstream)
		}
		data = append(data, newRecord(id, mc.Name, mc.Description, mc.Metadata, caps, status, internalMetadata))

		if s.cfg.IncludeAliasesInList {
			for _, alias := range mc.Aliases {
				if alias := strings.TrimSpace(alias); alias != "" {
					aliasMetadata := map[string]any{"type": "alias", "modelID": id}
					if upstream != hint.Unknown {
						aliasMetadata["upstream"] = string(upstream)
					}
					data = append(data, newRecord(
						alias,
						mc.Name,
						mc.Description,
						mc.Metadata,
						caps,
						status,
						aliasMetadata,
					))
				}
			}
		}
	}

	for peerID := range s.cfg.Peers {
		for _, modelID := range s.cfg.PeerModelIDs(peerID) {
			fqn := config.PeerModelFQN(peerID, modelID)
			modelIDs[fqn] = struct{}{}
			if resolvedPeer, resolvedModel, found := s.cfg.ResolvePeerModel(modelID); found &&
				resolvedPeer == peerID && resolvedModel == modelID {
				modelIDs[modelID] = struct{}{}
			}
			if record, ok := s.cfg.PeerModelRecord(peerID, modelID); ok {
				if rec, ok := peerCatalogRecord(fqn, peerID, modelID, record, created); ok {
					data = append(data, rec)
					continue
				}
			}
			data = append(data, newRecord(
				fqn,
				peerID+": "+modelID,
				"",
				nil,
				config.ModelCapConfig{},
				"",
				map[string]any{"type": "peer", "peerID": peerID},
			))
		}
	}

	for selectorID, selector := range s.cfg.Selectors {
		if !s.cfg.SelectorEnabled(selector) {
			continue
		}
		modelIDs[selectorID] = struct{}{}
		if selector.Unlisted {
			continue
		}
		status := "unloaded"
		for _, target := range selector.Targets {
			modelID, local := s.cfg.RealModelName(target)
			if local {
				state := running[modelID]
				if state == process.StateReady || state == process.StateStarting {
					status = "loaded"
				}
			}
			if selector.Strategy == config.SelectorStrategyPin || status == "loaded" {
				break
			}
		}
		internalMetadata := map[string]any{
			"type":     "selector",
			"strategy": selector.Strategy,
			"targets":  selector.Targets,
		}
		if selector.Strategy == config.SelectorStrategySpillover {
			internalMetadata["spillover"] = selector.Settings.Spillover
		}
		if selector.Strategy == config.SelectorStrategyFit {
			internalMetadata["no_evict"] = selector.Settings.NoEvict
		}
		data = append(data, newRecord(
			selectorID,
			selector.Name,
			selector.Description,
			selector.Metadata,
			config.ModelCapConfig{},
			status,
			internalMetadata,
		))
	}

	if profile, ok := s.cfg.Profiles[s.ActiveProfile()]; ok {
		for pin, target := range profile.Pins {
			if target == "" {
				continue
			}
			if _, shadowsModel := modelIDs[pin]; shadowsModel {
				continue
			}
			data = append(data, newRecord(
				pin,
				"",
				"",
				nil,
				config.ModelCapConfig{},
				"unloaded",
				map[string]any{"type": "profile"},
			))
		}
	}

	sort.Slice(data, func(i, j int) bool { return data[i].ID < data[j].ID })
	if isTailcatRequest(r.Context()) {
		exposed := s.cfg.Tailcat
		filtered := data[:0]
		if exposed != nil {
			for _, record := range data {
				if tailcatModelAllowed(exposed.Models, record.ID) {
					filtered = append(filtered, record)
				}
			}
		}
		data = filtered
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"object": "list",
		"data":   data,
	})
}

// runningModel is one entry in the /running listing.
type runningModel struct {
	Model       string `json:"model"`
	State       string `json:"state"`
	Cmd         string `json:"cmd"`
	Proxy       string `json:"proxy"`
	TTL         int    `json:"ttl"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// handleUnload stops every running local process. Peer models are remote and
// unaffected.
func (s *Server) handleUnload(w http.ResponseWriter, r *http.Request) {
	s.logUnloadRequest(r)
	s.local.Unload(0)
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("OK"))
}

// handleRunning lists local processes that are not stopped, joining each model
// ID against its config for the cmd/proxy/ttl/name/description metadata.
func (s *Server) handleRunning(w http.ResponseWriter, r *http.Request) {
	states := s.local.RunningModels()
	list := make([]runningModel, 0, len(states))
	for id, state := range states {
		mc := s.cfg.Models[id]
		list = append(list, runningModel{
			Model:       id,
			State:       string(state),
			Cmd:         mc.Cmd,
			Proxy:       mc.Proxy,
			TTL:         mc.UnloadAfter,
			Name:        mc.Name,
			Description: mc.Description,
		})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Model < list[j].Model })

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"running": list})
}

// discardResponseWriter satisfies http.ResponseWriter for preload requests,
// dropping the body while capturing the status code.
type discardResponseWriter struct {
	header http.Header
	status int
}

func (d *discardResponseWriter) Header() http.Header {
	if d.header == nil {
		d.header = make(http.Header)
	}
	return d.header
}

func (d *discardResponseWriter) Write(p []byte) (int, error) { return len(p), nil }

func (d *discardResponseWriter) WriteHeader(status int) {
	if swaputil.IsInformationalStatus(status) {
		return
	}
	d.status = status
}

// startPreload fires a background GET / at every model named in
// Hooks.OnStartup.Preload so they are warm before the first real request.
// Preload names are already resolved to real model IDs by config loading.
//
// The GET / only triggers the swap. Success is judged by whether the model's
// process reached StateReady, not by the upstream's response: many upstreams
// (llama-server built without its web UI, kokoro-fastapi, ...) answer "/"
// with 404 even though they are up and serving.
func (s *Server) startPreload() {
	models := s.cfg.Hooks.OnStartup.Preload
	if len(models) == 0 {
		return
	}
	go func() {
		for _, modelID := range models {
			if !s.local.Handles(modelID) {
				s.logs.ProxyLogs.Warnf("preload: model %s is not a local model, skipping", modelID)
				continue
			}
			if s.pause.Paused() {
				s.logs.ProxyLogs.Infof("preload: inference is paused, skipping model %s", modelID)
				continue
			}
			s.logs.ProxyLogs.Infof("preloading model: %s", modelID)

			req, err := http.NewRequestWithContext(s.shutdownCtx, http.MethodGet, "/", nil)
			if err != nil {
				continue
			}
			req = req.WithContext(swaputil.SetContext(req.Context(), swaputil.ReqContextData{Model: modelID, ModelID: modelID, Metadata: make(map[string]string)}))

			dw := &discardResponseWriter{status: http.StatusOK}
			s.local.ServeHTTP(dw, req)

			success := s.local.RunningModels()[modelID] == process.StateReady
			if !success {
				s.logs.ProxyLogs.Errorf("failed to preload model %s: not ready (status %d)", modelID, dw.status)
			}
			event.Emit(swaputil.ModelPreloadedEvent{ModelName: modelID, Success: success})
		}
	}()
}

// adoptEligibleModels returns the local model IDs eligible for startup adoption:
// those with a checkEndpoint set and a proxy address unique among local models.
// A shared proxy (e.g. several sglang models on one :30000) can't be attributed
// to a single model from a health probe alone, so those are excluded.
func adoptEligibleModels(models map[string]config.ModelConfig, handles func(string) bool) []string {
	proxyCount := map[string]int{}
	for id, mc := range models {
		if handles(id) {
			proxyCount[mc.Proxy]++
		}
	}
	var eligible []string
	for id, mc := range models {
		if !handles(id) {
			continue
		}
		endpoint := strings.TrimSpace(mc.CheckEndpoint)
		if endpoint == "" || endpoint == "none" {
			continue
		}
		if proxyCount[mc.Proxy] != 1 {
			continue
		}
		eligible = append(eligible, id)
	}
	sort.Strings(eligible)
	return eligible
}

// StartAdopt attaches to local models whose upstream is already answering at
// startup — e.g. a neighbor container left alive across a llama-swap restart.
// Without it RunningModels() reports nothing after a restart (every process
// starts StateStopped), so the next request could start a second model beside
// the live one and OOM on a unified-memory box. Only unique-proxy models are
// adopted (see adoptEligibleModels).
//
// Called explicitly for the INITIAL server only (from llama-swap.go), never
// from New — a hot reload builds a new server before shutting the old one down,
// so adopting there would attach to containers the old server is about to
// cmdStop, then cold-boot them. That reason holds only for models the old
// server stops: a detachOnShutdown model's container is left running across
// the reload, and since nothing adopts it the new server reports it Stopped
// (and uncounted by memory admission) until a request re-attaches it. Each
// model is probed in its own background goroutine for up to adoptProbeWindow;
// attaches are serialized, as they were when probing was a single pass.
func (s *Server) StartAdopt() {
	if !s.cfg.Hooks.OnStartup.Adopt {
		return
	}
	eligible := adoptEligibleModels(s.cfg.Models, s.local.Handles)
	if len(eligible) == 0 {
		return
	}
	client := &http.Client{Timeout: 2 * time.Second}
	var attachMu sync.Mutex
	for _, modelID := range eligible {
		go func() {
			mc := s.cfg.Models[modelID]
			if !s.waitUpstreamHealthy(client, mc.Proxy, mc.CheckEndpoint, adoptProbeWindow, adoptProbeInterval) {
				s.logs.ProxyLogs.Debugf("adopt: %s upstream not healthy within %s, not adopting", modelID, adoptProbeWindow)
				return
			}
			attachMu.Lock()
			defer attachMu.Unlock()
			s.adoptModel(modelID)
		}()
	}
}

// adoptProbeWindow bounds how long StartAdopt keeps probing an upstream that
// isn't healthy yet, because after a host reboot Docker restarts a neighbor
// container alongside llama-swap and it is still loading when the first probe
// fires: on 2026-09-28 parakeet answered /health 29s after llama-swap began
// listening, and the old one-shot probe silently skipped it. 10 minutes covers
// a vLLM/sglang cold boot on the GB10 (~9.5 min).
const (
	adoptProbeWindow   = 10 * time.Minute
	adoptProbeInterval = 5 * time.Second
)

// waitUpstreamHealthy probes proxy+endpoint every interval until it answers 200
// (true), window elapses, or the server shuts down (false).
func (s *Server) waitUpstreamHealthy(client *http.Client, proxy, endpoint string, window, interval time.Duration) bool {
	deadline := time.Now().Add(window)
	for {
		if s.probeUpstreamHealthy(client, proxy, endpoint) {
			return true
		}
		if time.Now().Add(interval).After(deadline) {
			return false
		}
		select {
		case <-s.shutdownCtx.Done():
			return false
		case <-time.After(interval):
		}
	}
}

// adoptModel attaches llama-swap to modelID's already-healthy upstream.
func (s *Server) adoptModel(modelID string) {
	// The probe window outlives startup, so a model llama-swap started itself
	// (a request in the window) also turns healthy here. Attaching it is a no-op
	// at best, and the attach request is memory-gate-exempt: if the model is
	// evicted before the scheduler handles it, it reloads a model nobody asked
	// for. So only a process that reads stopped (a container llama-swap does not
	// own) is adopted. The probe that got us here can be minutes old (attaches
	// are serialized, and another adopt may sit behind a swap), so the upstream
	// is probed again first and the state is read last, right before the send,
	// which leaves only that short gap for an eviction to slip through.
	mc := s.cfg.Models[modelID]
	if !s.probeUpstreamHealthy(&http.Client{Timeout: 2 * time.Second}, mc.Proxy, mc.CheckEndpoint) {
		s.logs.ProxyLogs.Infof("adopt: %s upstream no longer answering, not adopting", modelID)
		return
	}
	if st, owned := s.local.RunningModels()[modelID]; owned {
		s.logs.ProxyLogs.Infof("adopt: %s is already %s under llama-swap, not adopting", modelID, st)
		return
	}
	s.logs.ProxyLogs.Infof("adopt: %s upstream already running, attaching", modelID)
	req, err := http.NewRequestWithContext(s.shutdownCtx, http.MethodGet, "/", nil)
	if err != nil {
		return
	}
	// "adopt" marks this so the scheduler's memory-admission gate skips it:
	// adopt attaches to an ALREADY-RUNNING container and spends no new
	// memory, so gating it (and 503-refusing an unsized/over-budget model)
	// would leave a live container invisible to the ledger — the exact
	// restart-storm under-count admission exists to prevent. Preload
	// (startPreload) is NOT marked: it starts a model and must be gated.
	req = req.WithContext(swaputil.SetContext(req.Context(), swaputil.ReqContextData{Model: modelID, ModelID: modelID, Metadata: map[string]string{"adopt": "1"}}))
	// A running container makes the model's `docker compose up -d` cmd a
	// no-op and `docker wait` attaches; the health check passes and the
	// process becomes StateReady, so eviction planning sees it as live.
	// The attach is a side effect of routing through EnsureReady — the
	// probe response status is NOT a success signal (an adopted ASR/TTS
	// model legitimately 404s GET /), so we don't gate on it. A genuine
	// attach failure surfaces via the process's own health-check logging.
	dw := &discardResponseWriter{status: http.StatusOK}
	s.local.ServeHTTP(dw, req)
}

// probeUpstreamHealthy does a short GET to proxy+endpoint and reports a 200. It
// talks to the upstream directly (not through the router) so it observes an
// already-running container without triggering a model start.
func (s *Server) probeUpstreamHealthy(client *http.Client, proxy, endpoint string) bool {
	url := strings.TrimRight(proxy, "/") + "/" + strings.TrimLeft(strings.TrimSpace(endpoint), "/")
	req, err := http.NewRequestWithContext(s.shutdownCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("OK"))
}

// redirectRelative sends a redirect whose Location header stays relative to
// the URL the client requested. http.Redirect resolves its destination
// against the server-visible request path, which drops the path prefix when
// llama-swap runs behind a prefix-stripping reverse proxy (a browser resolves
// a relative Location against the URL it actually asked for, so the prefix
// survives). Target must not start with "/".
func redirectRelative(w http.ResponseWriter, target string, code int) {
	w.Header().Set("Location", target)
	w.WriteHeader(code)
}

func handleRootRedirect(w http.ResponseWriter, r *http.Request) {
	redirectRelative(w, "ui/", http.StatusFound)
}

// handleUpstreamRedirect sends /upstream to the Models page. The target uses
// the hash router (ui/#/models) so the document stays mounted at <prefix>/ui/:
// a path route (ui/models) would leave the UI's prefix detection in
// ui/src/lib/apiPath.ts unable to recover the proxy prefix, disconnecting the
// page behind a prefix-stripping reverse proxy.
func handleUpstreamRedirect(w http.ResponseWriter, r *http.Request) {
	redirectRelative(w, "ui/#/models", http.StatusFound)
}

// handleUpstream proxies ANY request under /upstream/<model>/<path> directly to
// the model's process, bypassing model dispatch by body/query inspection.
func (s *Server) handleUpstream(w http.ResponseWriter, r *http.Request) {
	upstreamPath := r.PathValue("upstreamPath")

	searchName, modelID, remainingPath, found := swaputil.FindModelInPath(s.cfg, "/"+upstreamPath)
	if !found {
		swaputil.SendResponse(w, r, http.StatusNotFound, "model not found")
		return
	}

	// Redirect /upstream/model to /upstream/model/ so relative URLs in upstream
	// responses resolve. The Location stays relative so the redirect keeps a
	// reverse proxy's path prefix (see redirectRelative). 301 for GET/HEAD,
	// 308 otherwise to preserve the method.
	//
	// The target is built from the last escaped segment of the requested URL,
	// not from searchName: a slash name ("author/model") arriving as two
	// segments would resolve "author/model/" against /upstream/author/ and
	// double the path, and a colon alias ("model1:high") would parse as a URL
	// scheme (RFC 3986 4.2). "./<segment>/" stays path-relative for both, and
	// reusing the escaped segment keeps %2F-encoded names redirecting to the
	// URL the client actually requested.
	if remainingPath == "/" && !strings.HasSuffix(r.URL.Path, "/") {
		escapedPath := r.URL.EscapedPath()
		newPath := "./" + escapedPath[strings.LastIndex(escapedPath, "/")+1:] + "/"
		if r.URL.RawQuery != "" {
			newPath += "?" + r.URL.RawQuery
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			redirectRelative(w, newPath, http.StatusMovedPermanently)
		} else {
			redirectRelative(w, newPath, http.StatusPermanentRedirect)
		}
		return
	}

	// Strip the /upstream/<model> prefix before forwarding. URL.Path is decoded,
	// so retain the matching escaped suffix in RawPath for the reverse proxy.
	escapedRemaining := swaputil.EscapedPathSuffix(r.URL.EscapedPath(), "/upstream/"+searchName)
	r.URL.Path = remainingPath
	r.URL.RawPath = escapedRemaining
	// Pin the resolved model so the router skips body/query extraction.
	*r = *r.WithContext(swaputil.SetContext(r.Context(), swaputil.ReqContextData{Model: searchName, ModelID: modelID, Metadata: make(map[string]string)}))

	// If the path matches an upstream.ignorePaths entry and the model is
	// not already loaded, refuse the request without triggering a swap. The
	// server was not able to process the response because the model was not
	// already loaded.
	for _, re := range s.cfg.Upstream.IgnorePaths {
		if !re.MatchString(remainingPath) {
			continue
		}
		if s.local.Handles(modelID) {
			state, ok := s.local.RunningModels()[modelID]
			if !ok || state != process.StateReady {
				swaputil.SendResponse(w, r, http.StatusConflict,
					fmt.Sprintf("model %s is not loaded; path matches upstream.ignorePaths", modelID))
				return
			}
		}
		// Either the model is already loaded (no swap would be triggered)
		// or this is a peer model (peer proxying never swaps). Fall through
		// to normal dispatch.
		break
	}

	switch {
	case s.local.Handles(modelID):
		s.serveLocal(w, r)
	case s.peer.Handles(modelID):
		s.peer.ServeHTTP(w, r)
	default:
		swaputil.SendResponse(w, r, http.StatusNotFound, "no router for model "+modelID)
	}
}

// peerCatalogRecord builds the /v1/models entry for a peer model from the
// peer's own entry, so its name, description, context length, capabilities
// and metadata carry through. meta.llamaswap is rewritten to describe the
// model as this instance's peer model. ok is false if the record cannot be
// read as a model entry.
func peerCatalogRecord(fqn, peerID, modelID string, record map[string]any, created int64) (modelRecord, bool) {
	raw, err := json.Marshal(record)
	if err != nil {
		return modelRecord{}, false
	}
	var rec modelRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return modelRecord{}, false
	}

	rec.ID = fqn
	rec.Object = "model"
	if rec.Created == 0 {
		rec.Created = created
	}
	if rec.OwnedBy == "" {
		rec.OwnedBy = "llama-swap"
	}
	name := strings.TrimSpace(rec.Name)
	if name == "" {
		name = modelID
	}
	rec.Name = peerID + ": " + name
	if rec.ContextWindow == 0 {
		rec.ContextWindow = rec.ContextLength
	}
	// The peer's status is a stale snapshot from its last catalog fetch.
	rec.Status = nil

	// Keep the peer's custom metadata but drop fields that describe the
	// model in the peer's own namespace.
	llamaSwap := map[string]any{}
	if peerMeta, ok := rec.Meta["llamaswap"].(map[string]any); ok {
		for key, value := range peerMeta {
			switch key {
			case "type", "modelID", "peerID", "strategy":
				continue
			}
			llamaSwap[key] = value
		}
	}
	llamaSwap["type"] = "peer"
	llamaSwap["peerID"] = peerID
	if rec.Meta == nil {
		rec.Meta = make(map[string]any)
	}
	rec.Meta["llamaswap"] = llamaSwap
	return rec, true
}
