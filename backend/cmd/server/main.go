package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/kapustaprusta/olyabob/backend/internal/api"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
	"github.com/kapustaprusta/olyabob/backend/internal/telegram"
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
	stories := story.New(pool, media)
	addKey, albumKey := os.Getenv("ADD_KEY"), os.Getenv("ALBUM_KEY")
	handler, err := api.New(stories, addKey, albumKey)
	if err != nil {
		return err
	}
	var workers sync.WaitGroup
	defer func() {
		stop()
		workers.Wait()
	}()
	workers.Go(func() { stories.RunPhotoPreviews(ctx) })
	if token := strings.TrimSpace(os.Getenv("TELEGRAM_BOT_TOKEN")); token != "" {
		inviteKey, err := telegramInviteKey(addKey, albumKey, os.Getenv("TELEGRAM_INVITE_KEY"))
		if err != nil {
			return err
		}
		workers.Go(func() {
			slog.Info("starting Telegram bot")
			telegram.Run(ctx, token, inviteKey, stories)
		})
	}

	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	server := http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadTimeout:       10 * time.Minute,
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

func telegramInviteKey(addKey, albumKey, inviteKey string) (string, error) {
	// Closing the web form closes submissions through Telegram as well.
	if addKey == "" || inviteKey == "" {
		return addKey, nil
	}
	if inviteKey == albumKey || !regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`).MatchString(inviteKey) {
		return "", errors.New("TELEGRAM_INVITE_KEY must be a valid start parameter different from ALBUM_KEY")
	}
	return inviteKey, nil
}
