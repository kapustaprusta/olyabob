package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/kapustaprusta/olyabob/backend/internal/api"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
	"github.com/kapustaprusta/olyabob/backend/migrations"
)

func main() {
	if err := run(); err != nil {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return fmt.Errorf("create database pool: %w", err)
	}
	defer pool.Close()

	dir := os.Getenv("MEDIA_DIR")
	if dir == "" {
		return errors.New("MEDIA_DIR is required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("create media directory: %w", err)
	}
	media, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("open media directory: %w", err)
	}
	defer media.Close()
	handler, err := api.New(story.New(pool, media), os.Getenv("ADD_KEY"), os.Getenv("ALBUM_KEY"))
	if err != nil {
		return err
	}

	startup, cancel := context.WithTimeout(ctx, 30*time.Second)
	err = migrations.Up(startup, pool)
	cancel()
	if err != nil {
		return fmt.Errorf("apply migrations: %w", err)
	}

	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	server := http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadTimeout:       2 * time.Minute,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	done := make(chan error, 1)
	go func() {
		slog.Info("starting HTTP server", "addr", addr)
		done <- server.ListenAndServe()
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}
