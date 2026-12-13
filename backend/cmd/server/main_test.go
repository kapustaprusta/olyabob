package main

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestTelegramInviteKey(t *testing.T) {
	for _, tt := range []struct{ add, invite, want string }{
		{"demo", "", "demo"},
		{"demo", "friends_1-2", "friends_1-2"},
		{"", "friends_1-2", ""},
	} {
		key, err := telegramInviteKey(tt.add, "album", tt.invite)
		require.NoError(t, err)
		require.Equal(t, tt.want, key)
	}
	for _, invalid := range []string{"album", "not a link", strings.Repeat("x", 65)} {
		_, err := telegramInviteKey("demo", "album", invalid)
		require.Error(t, err)
	}
}
