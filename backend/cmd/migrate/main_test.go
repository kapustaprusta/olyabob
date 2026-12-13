package main

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRun(t *testing.T) {
	require.EqualError(t, run(t.Context(), nil, ""), "DATABASE_URL is required")
	require.EqualError(t, run(t.Context(), []string{"up"}, ""), "DATABASE_URL is required")
	require.EqualError(t, run(t.Context(), []string{"down"}, ""), "usage: migrate [up]")
	require.EqualError(t, run(t.Context(), []string{"up", "1"}, ""), "usage: migrate [up]")

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.ErrorIs(t, run(ctx, nil, "postgres://localhost/olyabob"), context.Canceled)
}
