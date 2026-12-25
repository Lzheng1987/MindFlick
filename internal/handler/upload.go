package handler

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"naotu/internal/router"
)

// UploadHandler 文件上传
type UploadHandler struct{}

// NewUploadHandler 构造
func NewUploadHandler() *UploadHandler { return &UploadHandler{} }

// Register 注册路由
func (h *UploadHandler) Register(r *router.Router) {
	r.POST("/api/upload/music", h.UploadMusic)
}

// UploadMusic 上传背景音乐文件
// POST /api/upload/music  multipart form: file=...
// 返回: {"url": "/uploads/music/xxx.mp3", "name": "xxx.mp3"}
func (h *UploadHandler) UploadMusic(w http.ResponseWriter, r *http.Request, _ router.Params) {
	// 限制大小 20MB
	if err := r.ParseMultipartForm(20 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "file too large or invalid: "+err.Error())
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "file field is required")
		return
	}
	defer file.Close()

	// 仅允许音频格式
	ext := filepath.Ext(header.Filename)
	allowedExt := map[string]bool{".mp3": true, ".wav": true, ".ogg": true, ".m4a": true, ".aac": true, ".flac": true}
	if !allowedExt[ext] {
		writeError(w, http.StatusBadRequest, "unsupported audio format: "+ext)
		return
	}

	// 保存到 uploads/music/ 目录
	musicDir := filepath.Join("uploads", "music")
	if err := os.MkdirAll(musicDir, 0755); err != nil {
		writeError(w, http.StatusInternalServerError, "create dir failed: "+err.Error())
		return
	}

	// 生成唯一文件名
	safeName := newID("music") + ext
	dstPath := filepath.Join(musicDir, safeName)

	dst, err := os.Create(dstPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "create file failed: "+err.Error())
		return
	}
	defer dst.Close()

	if _, err := io.Copy(dst, file); err != nil {
		writeError(w, http.StatusInternalServerError, "save file failed: "+err.Error())
		return
	}

	url := fmt.Sprintf("/uploads/music/%s", safeName)
	writeJSON(w, http.StatusOK, map[string]any{
		"url":  url,
		"name": header.Filename,
	})
}
