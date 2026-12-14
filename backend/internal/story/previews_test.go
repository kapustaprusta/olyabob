package story

import (
	"bytes"
	"image/jpeg"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPreparePhotoOrientation(t *testing.T) {
	media, err := os.OpenRoot(t.TempDir())
	require.NoError(t, err)
	defer media.Close()
	s := New(nil, media)
	src, err := os.ReadFile("../../../interactive-mockups/album/assets/cake.jpg")
	require.NoError(t, err)
	// EXIF orientation 6 rotates this 1024 x 1280 fixture clockwise.
	exif := []byte("\xff\xe1\x00\x22Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01" +
		"\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00")
	original := bytes.Join([][]byte{src[:2], exif, src[2:]}, nil)
	require.NoError(t, media.WriteFile("photo", original, 0600))
	require.NoError(t, s.preparePhoto("photo", true))
	for name, width := range map[string]int{"photo.card.jpg": 1200, "photo.thumb.jpg": 480} {
		data, err := media.ReadFile(name)
		require.NoError(t, err)
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		require.NoError(t, err)
		require.Equal(t, width, cfg.Width)
		require.Equal(t, width*4/5, cfg.Height)
	}
	after, err := media.ReadFile("photo")
	require.NoError(t, err)
	require.Equal(t, original, after)
}
