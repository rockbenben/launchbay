package model

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"strings"
	"testing"
)

func TestCardPhotoLimits(t *testing.T) {
	photo := func(w, h int) string {
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, w, h)), nil); err != nil {
			t.Fatal(err)
		}
		return CardPhotoPrefix + base64.StdEncoding.EncodeToString(buf.Bytes())
	}
	good := photo(800, 400)
	if !ValidCardStyle(good) {
		t.Fatal("valid JPEG rejected")
	}
	for _, bad := range []string{photo(801, 20), photo(1, 801), good[:len(good)-8], good + "\n", CardPhotoPrefix + "AAAA", good + strings.Repeat("A", 90000), "https://example.org/card.jpg"} {
		if ValidCardStyle(bad) {
			t.Fatalf("invalid photo accepted (%d bytes)", len(bad))
		}
	}
}
