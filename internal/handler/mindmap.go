// Package handler HTTP 处理器
package handler

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"naotu/internal/db"
	"naotu/internal/model"
	"naotu/internal/router"
)

// MindMapHandler 脑图相关接口
type MindMapHandler struct {
	repo *db.MindMapRepo
}

// NewMindMapHandler 构造
func NewMindMapHandler() *MindMapHandler {
	return &MindMapHandler{repo: db.NewMindMapRepo()}
}

// Register 注册到路由
func (h *MindMapHandler) Register(r *router.Router) {
	r.GET("/api/mindmaps", h.List)
	r.POST("/api/mindmaps", h.Create)
	r.GET("/api/mindmaps/:id", h.Get)
	r.PUT("/api/mindmaps/:id", h.Update)
	r.DELETE("/api/mindmaps/:id", h.Delete)
}

// List 列表
func (h *MindMapHandler) List(w http.ResponseWriter, r *http.Request, _ router.Params) {
	list, err := h.repo.List()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": list})
}

// Create 创建
func (h *MindMapHandler) Create(w http.ResponseWriter, r *http.Request, _ router.Params) {
	var m model.MindMap
	if err := decodeJSON(r, &m); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if m.Title == "" {
		m.Title = "新建脑图"
	}
	if m.Root == nil {
		m.Root = &model.Node{ID: newID("root"), Topic: m.Title}
	} else if m.Root.ID == "" {
		m.Root.ID = newID("root")
	}
	if err := h.repo.Create(&m); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

// Get 获取
func (h *MindMapHandler) Get(w http.ResponseWriter, r *http.Request, p router.Params) {
	id, ok := parseID(w, p)
	if !ok {
		return
	}
	m, err := h.repo.Get(id)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "mindmap not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, m)
}

// Update 更新
func (h *MindMapHandler) Update(w http.ResponseWriter, r *http.Request, p router.Params) {
	id, ok := parseID(w, p)
	if !ok {
		return
	}
	var m model.MindMap
	if err := decodeJSON(r, &m); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	m.ID = id
	if m.Root == nil {
		m.Root = &model.Node{ID: newID("root"), Topic: m.Title}
	}
	if err := h.repo.Update(&m); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "mindmap not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, m)
}

// Delete 删除
func (h *MindMapHandler) Delete(w http.ResponseWriter, r *http.Request, p router.Params) {
	id, ok := parseID(w, p)
	if !ok {
		return
	}
	if err := h.repo.Delete(id); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "mindmap not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ----- helpers -----

func parseID(w http.ResponseWriter, p router.Params) (int64, bool) {
	raw := p["id"]
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid id")
		return 0, false
	}
	return id, true
}

func decodeJSON(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// newID 生成节点 ID
func newID(prefix string) string {
	return prefix + "_" + randHex(8)
}

func randHex(n int) string {
	const hexChars = "0123456789abcdef"
	b := make([]byte, n)
	_, _ = rand.Read(b)
	for i, c := range b {
		b[i] = hexChars[c%16]
	}
	return string(b)
}
