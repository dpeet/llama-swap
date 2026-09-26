package process

import (
	"context"
	"github.com/mostlygeek/llama-swap/internal/hint"
	"net/http"
	"time"

	"github.com/mostlygeek/llama-swap/internal/logmon"
)

type ProcessState string

const (
	StateStopped  ProcessState = ProcessState("stopped")
	StateStarting ProcessState = ProcessState("starting")
	StateReady    ProcessState = ProcessState("ready")
	StateStopping ProcessState = ProcessState("stopping")

	// process is shutdown and will not be restarted
	StateShutdown ProcessState = ProcessState("shutdown")
)

// Status is a snapshot of a process's state together with when it became
// ready. All fields are read at once, so they never disagree.
type Status struct {
	State ProcessState
	// ReadySince is when the process last entered StateReady. It is the zero
	// time unless State is StateReady.
	ReadySince time.Time
	// Loading is the latest loading progress the upstream reported through
	// its health check. Only set while State is StateStarting.
	Loading *LoadingProgress
	// Upstream is the server family detected when the process became ready,
	// or hint.Unknown before detection finishes or when it failed. Only set
	// while State is StateReady.
	Upstream hint.Upstream
}

type Process interface {
	// Run starts the process blocks until the process is terminated.
	// The timeout parameter controls how long to wait for the process to get
	// to a ready state to process traffic
	Run(timeout time.Duration) error

	// WaitReady blocks until the process is ready to serve requests
	// or the context is cancelled. It returns nil when the process is ready
	//
	// WaitReady only subscribes, it never starts anything, and it cannot tell
	// "stopped, but a start is coming" apart from "stopped, and nothing is
	// coming" — a subscription that arrives after a start has already failed or
	// been aborted waits for a process nobody is going to start. Pass a context
	// with a deadline if that matters. Callers that want the process serving
	// should use EnsureReady, which has neither problem.
	WaitReady(context.Context) error

	// EnsureReady brings the process to a ready state and blocks until it is
	// serving, the start fails, or ctx is cancelled. The timeout parameter
	// controls how long to wait for the process to become ready.
	//
	// Unlike Run, the decision of whether a start is needed is made inside the
	// process's own state machine, so callers never inspect State() first and
	// cannot race a concurrent transition:
	//
	//	ready    -> returns nil immediately
	//	stopped  -> starts the process and waits for it to become ready
	//	stopping -> waits for the stop to finish, then starts
	//	shutdown -> returns an error
	EnsureReady(ctx context.Context, timeout time.Duration) error

	// Stop blocks until the process has terminated. It returns nil when the
	// process exited on its own within the graceful timeout, and ErrForcedKill
	// when that window expired and the process group had to be SIGKILLed — in
	// which case the upstream (e.g. a container the cmd merely attached to) may
	// still be alive and holding its resources. Stopping an already-stopped
	// process is an idempotent no-op and returns nil.
	Stop(timeout time.Duration) error

	// Detach is like Stop but skips CmdStop: it signals only llama-swap's own
	// supervisor process (and its group), leaving a detached upstream — a
	// neighbor container the cmd started with `docker compose up -d; exec docker
	// wait <ctr>` — running. Used for llama-swap's own shutdown/reload so such a
	// container survives a restart; swaps and TTL unloads use Stop instead.
	Detach(timeout time.Duration) error

	// State returns the current state of the process
	// Note: this is a snapshot of the state at the time of the call
	// and may change at any time after the call returns.
	State() ProcessState

	// Status returns the current state and, while ready, when the process
	// became ready, read together as one snapshot.
	Status() Status

	// ServeHTTP forwards requests to the underlying process
	// Calling it when the process is not ready will result in a
	// 503 response with an error body identifying llama-swap as the source
	ServeHTTP(http.ResponseWriter, *http.Request)

	// Logger returns the monitor that captures this process's stdout/stderr.
	Logger() *logmon.Monitor

	// OnSelfStop registers fn to be told whenever the process stops without its
	// owner calling Stop or Detach: a TTL unload (err is that stop's result,
	// ErrForcedKill when it had to force-kill) or an unexpected upstream exit
	// (err nil). The owner needs this because its own bookkeeping (the router's
	// queue and memory ledger) otherwise never learns of the stop. fn runs on
	// the process's own goroutines, so it must return promptly and must not
	// call back into the process. A later call replaces fn.
	OnSelfStop(fn func(err error))

	// UpstreamSeenHealthy reports whether the upstream of the current or most
	// recent run ever answered its checkEndpoint with a 200 (the start's
	// health check passed, which is also how an adopt attaches). It is reset
	// when a new start begins and kept after a stop. False for a run aborted
	// while still loading and for checkEndpoint "none", where nothing was
	// probed. The router uses it to decide whether a refused connection on the
	// model's port after a forced kill means the upstream is gone, or only that
	// it never opened the port.
	UpstreamSeenHealthy() bool

	// TakeForcedStop reports whether the most recent stop of this process had
	// to force-kill (ErrForcedKill), on any path: an owner's Stop, a TTL unload,
	// or the teardown of a failed or aborted start. It is recorded before the
	// process reads Stopped, and cleared when a new start begins. The report is
	// handed out once: a true return also clears it, so a caller that has
	// accounted for the forced stop (the router's memory ledger records a leak)
	// is not told again after that leak has been settled. The router needs it
	// because a forced stop is otherwise only visible to whoever called the
	// stop: a Stop on an already-stopped process returns nil, and a TTL stop's
	// own report (OnSelfStop) arrives asynchronously.
	TakeForcedStop() bool
}
