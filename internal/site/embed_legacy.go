package site

import (
	"embed"
	"io/fs"
)

// legacyUI contains the reduced, iOS 12 compatible dashboard UI. It is plain
// ES5 / SVG / classic CSS with no build step, so it can be served as-is to
// browsers that cannot run the modern React app (no ES modules, no fetch, no
// CSS custom properties -- e.g. Safari on iOS 12.5.8).
//
//go:embed all:legacy
var legacyDir embed.FS

// LegacyDirFS contains the embedded legacy directory files (without the "legacy" prefix)
var LegacyDirFS, _ = fs.Sub(legacyDir, "legacy")
