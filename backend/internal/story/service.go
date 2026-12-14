package story

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/kapustaprusta/olyabob/backend/internal/db"
)

type Service struct {
	*db.Queries
	pool          *pgxpool.Pool
	media         *os.Root
	photosChanged chan struct{}
}

func New(pool *pgxpool.Pool, media *os.Root) *Service {
	return &Service{Queries: db.New(pool), pool: pool, media: media, photosChanged: make(chan struct{}, 1)}
}

type Receipt struct {
	ID      string `json:"id"`
	Palette int    `json:"palette"`
}

func Palette(number int64) int {
	return int((number - 1) % paletteCount)
}

// PhotoName keeps the original URL and filename for the first slide.
func PhotoName(index int) string {
	if index == 0 {
		return "photo"
	}
	return "photo-" + strconv.Itoa(index+1)
}

func (s *Service) Preview(ctx context.Context) (int, error) {
	number, err := s.NextStoryNumber(ctx)
	if err != nil {
		return 0, err
	}
	return Palette(number), nil
}

// Submit keeps each upload private until the database transaction commits.
// Concurrent requests for the same ID never write to each other's files.
func (s *Service) Submit(ctx context.Context, upload Upload) (Receipt, bool, error) {
	p, err := upload.parse()
	if err != nil {
		return Receipt{}, false, err
	}
	id := p.ID.String()
	dir := rand.Text()
	if err := s.media.Mkdir(dir, 0700); err != nil {
		return Receipt{}, false, err
	}
	keep := false
	defer func() {
		if !keep {
			s.media.RemoveAll(dir)
		}
	}()

	// Hash normalized fields before assigning random paths, then one fixed-size
	// digest per attachment. Multipart boundaries and filenames can change on retry.
	signature := sha256.New()
	if err := json.NewEncoder(signature).Encode(p.CreateStoryParams); err != nil {
		return Receipt{}, false, err
	}
	paths := make([]string, len(upload.Photos))
	for i, open := range upload.Photos {
		paths[i] = dir + "/" + PhotoName(i)
		if err := s.saveFile(paths[i], open, false, signature); err != nil {
			return Receipt{}, false, err
		}
	}
	p.PhotoPath = paths[0]
	if p.VoiceDurationMs.Valid {
		p.VoicePath = pgtype.Text{String: dir + "/voice", Valid: true}
		if err := s.saveFile(p.VoicePath.String, upload.Voice, true, signature); err != nil {
			return Receipt{}, false, err
		}
	}
	p.Signature = signature.Sum(nil)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Receipt{}, false, err
	}
	defer tx.Rollback(context.Background())
	queries := s.Queries.WithTx(tx)
	// Readers may still preview during this short, serialized write. A rolled
	// back insert never reserves a number and a retry keeps the original color.
	if err := queries.LockStories(ctx); err != nil {
		return Receipt{}, false, err
	}
	previous, err := queries.StorySignature(ctx, p.ID)
	if err == nil {
		if !bytes.Equal(previous.Signature, p.Signature) {
			return Receipt{}, false, ErrConflict
		}
		return Receipt{id, Palette(previous.StoryNumber)}, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Receipt{}, false, err
	}
	p.StoryNumber, err = queries.NextStoryNumber(ctx)
	if err != nil {
		return Receipt{}, false, err
	}
	receipt := Receipt{id, Palette(p.StoryNumber)}
	if p.preview != nil && *p.preview != receipt.Palette {
		return receipt, false, ErrPaletteChanged
	}
	if err := queries.CreateStory(ctx, p.CreateStoryParams); err != nil {
		return Receipt{}, false, err
	}
	// Keep CreateStoryParams unchanged so retries of pre-carousel submissions
	// produce exactly the same signature.
	if len(paths) > 1 {
		err := queries.SetExtraPhotos(ctx, db.SetExtraPhotosParams{ID: p.ID, ExtraPhotoPaths: paths[1:]})
		if err != nil {
			return Receipt{}, false, err
		}
	}
	// A lost connection during COMMIT may mean the row is already visible.
	// In that case preserve its files, even if the client must retry.
	err = tx.Commit(ctx)
	keep = !errors.Is(err, pgx.ErrTxCommitRollback)
	if err == nil {
		// One outstanding notification covers all newly committed stories.
		select {
		case s.photosChanged <- struct{}{}:
		default:
		}
	}
	return receipt, err == nil, err
}

func (s *Service) saveFile(path string, open Attachment, voice bool, signature io.Writer) error {
	src, err := open()
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := s.media.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer dst.Close()
	digest := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, digest), io.LimitReader(src, MaxFileSize+1))
	if err != nil {
		return err
	}
	if n > MaxFileSize {
		return ErrTooLarge
	}
	if _, err := mediaType(dst, voice); err != nil {
		return err
	}
	if err := dst.Sync(); err != nil {
		return err
	}
	_, err = signature.Write(digest.Sum(nil))
	return err
}

func (s *Service) OpenMedia(ctx context.Context, rawID, kind, size string) (*os.File, string, error) {
	var id pgtype.UUID
	if id.Scan(rawID) != nil || id.String() != rawID {
		return nil, "", fs.ErrNotExist
	}
	files, err := s.StoryFiles(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", fs.ErrNotExist
	}
	if err != nil {
		return nil, "", err
	}
	var path string
	switch kind {
	case "photo":
		path = files.PhotoPath
	case "voice":
		path = files.VoicePath.String
	default:
		for i, extra := range files.ExtraPhotoPaths {
			if kind == PhotoName(i+1) {
				path = extra
				break
			}
		}
	}
	if path == "" {
		return nil, "", fs.ErrNotExist
	}
	f, err := s.media.Open(path)
	if err != nil {
		return nil, "", err
	}
	mime, err := mediaType(f, kind == "voice")
	if err != nil {
		f.Close()
		return nil, "", err
	}
	// Only serve completed previews of an existing, authorized photo.
	if kind != "voice" && (size == "card" || size == "thumb") {
		preview, err := s.media.Open(path + "." + size + ".jpg")
		// Only the card can fall back to the original. Thumbnails are preloaded.
		if err == nil || size == "thumb" {
			f.Close()
			return preview, "image/jpeg", err
		}
	}
	return f, mime, nil
}

func mediaType(file io.ReaderAt, voice bool) (string, error) {
	var buf [512]byte
	n, err := file.ReadAt(buf[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	mime := http.DetectContentType(buf[:n])
	if voice {
		switch mime {
		case "video/webm":
			return "audio/webm", nil
		case "video/mp4":
			return "audio/mp4", nil
		case "application/ogg":
			return "audio/ogg", nil
		}
		if safariMP4(buf[:n]) {
			return "audio/mp4", nil
		}
	} else {
		switch mime {
		case "image/jpeg", "image/gif", "image/png", "image/webp":
			return mime, nil
		}
	}
	return "", ErrUnsupported
}

// Safari's audio-only recordings can lack an mp4 brand recognized by DetectContentType.
func safariMP4(data []byte) bool {
	if len(data) < 16 || string(data[4:8]) != "ftyp" {
		return false
	}
	size := int(binary.BigEndian.Uint32(data[:4]))
	if size < 16 || size > len(data) || size%4 != 0 {
		return false
	}
	switch string(data[8:12]) {
	case "M4A ", "isom":
		return true
	case "iso5":
		// WebKit emits an isom-compatible ftyp followed by a moov box.
		if len(data)-size < 8 || binary.BigEndian.Uint32(data[size:]) < 8 || string(data[size+4:size+8]) != "moov" {
			return false
		}
		for i := 16; i < size; i += 4 {
			if string(data[i:i+4]) == "isom" {
				return true
			}
		}
	}
	return false
}
