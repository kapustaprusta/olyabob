package story

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"io"
	"log/slog"
	"time"

	"github.com/disintegration/imaging"
)

// RunPhotoPreviews catches up at startup and after commits. Only one photo is
// decoded at a time, outside the upload transaction and the album read path.
func (s *Service) RunPhotoPreviews(ctx context.Context) {
	var last int64
	for ctx.Err() == nil {
		rows, err := s.PhotosAfter(ctx, last)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			slog.WarnContext(ctx, "list photos for previews", "error", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Second):
				continue
			}
		}
		for _, row := range rows {
			for i, path := range append([]string{row.PhotoPath}, row.ExtraPhotoPaths...) {
				if ctx.Err() != nil {
					return
				}
				if err := s.preparePhoto(path, i == 0); err != nil {
					slog.WarnContext(ctx, "prepare photo previews", "story", row.StoryNumber, "slide", i+1, "error", err)
				}
			}
			last = row.StoryNumber
		}
		select {
		case <-ctx.Done():
			return
		case <-s.photosChanged:
		}
	}
}

func (s *Service) preparePhoto(path string, cover bool) error {
	const thumbSize, cardSize = 480, 1200
	card, thumb := path+".card.jpg", path+".thumb.jpg"
	f, err := s.media.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	// Keep other formats (including animation and transparency) untouched.
	cfg, err := jpeg.DecodeConfig(io.NewSectionReader(f, 0, MaxFileSize))
	if err != nil || int64(cfg.Width)*int64(cfg.Height) > 50_000_000 {
		return nil
	}
	long := max(cfg.Width, cfg.Height)
	_, cardErr := s.media.Stat(card)
	_, thumbErr := s.media.Stat(thumb)
	needCard := long > cardSize && cardErr != nil
	needThumb := cover && long > thumbSize && thumbErr != nil
	if !needCard && !needThumb {
		return nil
	}
	img, err := imaging.Decode(f, imaging.AutoOrientation(true))
	if err != nil {
		return err
	}
	if needCard {
		img = imaging.Fit(img, cardSize, cardSize, imaging.Linear)
		if err := s.savePreview(card, img, 86, info.Size()); err != nil {
			return err
		}
	}
	if needThumb {
		return s.savePreview(thumb, imaging.Fit(img, thumbSize, thumbSize, imaging.Linear), 80, info.Size())
	}
	return nil
}

func (s *Service) savePreview(path string, img image.Image, quality int, originalSize int64) error {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		return err
	}
	if int64(buf.Len()) >= originalSize {
		return nil
	}
	// Readers keep using the original until the entire copy is ready.
	tmp := path + ".tmp"
	defer s.media.Remove(tmp)
	if err := s.media.WriteFile(tmp, buf.Bytes(), 0600); err != nil {
		return err
	}
	return s.media.Rename(tmp, path)
}
