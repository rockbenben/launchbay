package model

import (
	"bytes"
	"encoding/base64"
	"image/jpeg"
	"image/png"
	"strings"
)

const UploadedIconPrefix = "data:image/png;base64,"

const (
	maxUploadedIconBytes = 20 << 10
	maxUploadedIconSide  = 64
)

// ValidUploadedIcon checks the PNG stored on the bookmark. Bound the decoded
// dimensions before decompressing and require an unbroken, canonical base64 value.
func ValidUploadedIcon(icon string) bool {
	data := uploadedBytes(icon, UploadedIconPrefix, maxUploadedIconBytes)
	if data == nil {
		return false
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > maxUploadedIconSide || cfg.Height > maxUploadedIconSide {
		return false
	}
	_, err = png.Decode(bytes.NewReader(data))
	return err == nil
}

const CardPhotoPrefix = "data:image/jpeg;base64,"

func ValidCardPhoto(value string) bool {
	data := uploadedBytes(value, CardPhotoPrefix, 64<<10)
	if data == nil {
		return false
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 800 || cfg.Height > 800 {
		return false
	}
	_, err = jpeg.Decode(bytes.NewReader(data))
	return err == nil
}

func uploadedBytes(value, prefix string, limit int) []byte {
	encoded, ok := strings.CutPrefix(value, prefix)
	if !ok || len(encoded) > base64.StdEncoding.EncodedLen(limit) {
		return nil
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) > limit || base64.StdEncoding.EncodeToString(data) != encoded {
		return nil
	}
	return data
}
