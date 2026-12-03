package hub

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/henrygd/beszel/internal/hub/utils"
	"github.com/henrygd/beszel/internal/site"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// legacyBasePath is the URL prefix the legacy UI is served from.
const legacyBasePath = "/legacy"

// legacyContentTypes maps legacy UI file extensions to the content type served.
// Go's ServeContent would otherwise sniff .css / .js as text/plain, which old
// Safari refuses to apply.
var legacyContentTypes = map[string]string{
	".html": "text/html; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".js":   "application/javascript; charset=utf-8",
	".svg":  "image/svg+xml",
	".png":  "image/png",
}

// registerLegacyRoutes serves the reduced dashboard UI for browsers that cannot
// run the modern app (no ES modules, no fetch, no CSS custom properties), such
// as Safari on iOS 12.5.8. Registered before the app catch-all so the static
// wildcard wins over "/{path...}".
func registerLegacyRoutes(hub *Hub, se *core.ServeEvent) {
	indexFile, _ := fs.ReadFile(site.LegacyDirFS, "index.html")
	html := modifyLegacyIndexHTML(hub, indexFile)
	serveIndex := func(e *core.RequestEvent) error {
		if csp, ok := utils.GetEnv("CSP"); ok {
			e.Response.Header().Del("X-Frame-Options")
			e.Response.Header().Set("Content-Security-Policy", csp)
		}
		e.Response.Header().Set("Cache-Control", "no-cache")
		return e.HTML(http.StatusOK, html)
	}
	se.Router.GET(legacyBasePath, serveIndex)
	se.Router.GET(legacyBasePath+"/{path...}", func(e *core.RequestEvent) error {
		name := e.Request.PathValue("path")
		if name == "" {
			return serveIndex(e)
		}
		// only known files from the embedded directory are served
		if strings.Contains(name, "/") || strings.Contains(name, "\\") || !strings.Contains(name, ".") {
			return e.NotFoundError("The requested resource wasn't found.", nil)
		}
		ext := strings.ToLower(filepath.Ext(name))
		contentType, ok := legacyContentTypes[ext]
		if !ok {
			return e.NotFoundError("The requested resource wasn't found.", nil)
		}
		if _, err := fs.Stat(site.LegacyDirFS, name); err != nil {
			return e.NotFoundError("The requested resource wasn't found.", nil)
		}
		e.Response.Header().Set("Content-Type", contentType)
		// Unlike the modern app's hashed asset filenames, these names are fixed,
		// so caching them would leave old browsers running stale code after an
		// upgrade -- and this is exactly the audience that cannot hard-refresh
		// easily. Revalidate on every load instead. embed.FS reports a zero
		// mod time, so there is no Last-Modified and no 304 to be had; the
		// assets are a few tens of KB, which is the cheaper mistake.
		e.Response.Header().Set("Cache-Control", "no-cache")
		return e.FileFS(site.LegacyDirFS, name)
	})
}

// modifyLegacyIndexHTML injects the public app information and the asset URL
// prefixes into the legacy index.html content. Asset URLs are absolute so the
// page works the same at /legacy and /legacy/ (and under a base path).
func modifyLegacyIndexHTML(hub *Hub, html []byte) string {
	info := getPublicAppInfo(hub)
	content, err := json.Marshal(info)
	if err != nil {
		return string(html)
	}
	basePath := info.BASE_PATH
	assetBase := strings.TrimSuffix(basePath, "/") + legacyBasePath + "/"
	htmlContent := strings.ReplaceAll(string(html), "{assetBase}", assetBase)
	htmlContent = strings.ReplaceAll(htmlContent, "{base}", basePath)
	return strings.Replace(htmlContent, "\"{info}\"", string(content), 1)
}
