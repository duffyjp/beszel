//go:build testing

package hub_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
)

// TestLegacyRoutes checks that the reduced iOS 12 dashboard is served from
// /legacy with usable content types, and that unknown / traversal-ish paths
// under it are rejected.
func TestLegacyRoutes(t *testing.T) {
	hub, handler := firstUserTestMux(t)
	defer hub.Cleanup()

	tests := []struct {
		path         string
		status       int
		contentType  string
		contains     string
		cacheControl string
	}{
		{"/legacy", http.StatusOK, "text/html", `src="/legacy/legacy-app.js"`, "no-cache"},
		{"/legacy/", http.StatusOK, "text/html", "BESZEL_INFO", "no-cache"},
		{"/legacy/legacy.css", http.StatusOK, "text/css", ".topbar", "no-cache"},
		{"/legacy/legacy-utils.js", http.StatusOK, "application/javascript", "parsePbDate", "no-cache"},
		{"/legacy/legacy-api.js", http.StatusOK, "application/javascript", "auth-with-password", "no-cache"},
		{"/legacy/legacy-charts.js", http.StatusOK, "application/javascript", "createElementNS", "no-cache"},
		{"/legacy/legacy-app.js", http.StatusOK, "application/javascript", "BZ.api", "no-cache"},
		{"/legacy/index.html", http.StatusOK, "text/html", "BESZEL_INFO", "no-cache"},
		{"/legacy/missing.css", http.StatusNotFound, "", "", ""},
		{"/legacy/legacy.go", http.StatusNotFound, "", "", ""},
		{"/legacy/nested/legacy.css", http.StatusNotFound, "", "", ""},
	}

	for _, tt := range tests {
		req := httptest.NewRequest(http.MethodGet, tt.path, nil)
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, req)

		assert.Equal(t, tt.status, recorder.Code, "path=%q", tt.path)
		if tt.contentType != "" {
			assert.Contains(t, recorder.Header().Get("Content-Type"), tt.contentType, "path=%q", tt.path)
		}
		// the legacy asset names are not content hashed, so they must revalidate
		if tt.cacheControl != "" {
			assert.Equal(t, tt.cacheControl, recorder.Header().Get("Cache-Control"), "path=%q", tt.path)
		}
		if tt.contains != "" {
			assert.Contains(t, recorder.Body.String(), tt.contains, "path=%q", tt.path)
		}
	}
}
