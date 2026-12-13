package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

type healthStore struct {
	store
	check func(context.Context) error
}

func (s healthStore) CheckStories(ctx context.Context) error { return s.check(ctx) }

func TestHealth(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		code int
		body string
	}{
		{"ready", nil, http.StatusOK, `{"status":"ok"}`},
		{"database unavailable", errors.New("internal error"), http.StatusServiceUnavailable, `{"status":"unavailable"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			handler, err := New(healthStore{check: func(ctx context.Context) error {
				_, bounded := ctx.Deadline()
				require.True(t, bounded)
				return tt.err
			}}, "add", "album")
			require.NoError(t, err)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/health", nil))

			require.Equal(t, tt.code, w.Code)
			require.Equal(t, "application/json", w.Header().Get("Content-Type"))
			require.JSONEq(t, tt.body, w.Body.String())
		})
	}
}
