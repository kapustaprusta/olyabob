package testutil

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
	"github.com/kapustaprusta/olyabob/backend/migrations"
	"github.com/stretchr/testify/require"
)

// Use a fresh schema so these opt-in tests never read or replace existing stories.
func Album(t *testing.T) (*story.Service, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	require.NoError(t, err)
	schema := "album_" + strings.ToLower(rand.Text())
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	_, err = pool.Exec(t.Context(), "CREATE SCHEMA "+schema)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := pool.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		require.NoError(t, err)
	})
	require.NoError(t, migrations.Up(t.Context(), pool))
	dir := t.TempDir()
	media, err := os.OpenRoot(dir)
	require.NoError(t, err)
	t.Cleanup(func() { media.Close() })
	return story.New(pool, media), dir
}
