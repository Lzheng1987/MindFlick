// Package router 提供一个轻量的 HTTP 路由器，支持路径参数 :id
package router

import (
	"net/http"
	"strings"
)

// HandlerFunc 路由处理函数签名
type HandlerFunc func(http.ResponseWriter, *http.Request, Params)

// Params 路径参数
type Params map[string]string

// Router 简单路由器
type Router struct {
	roots    map[string]*node
	handlers map[string]HandlerFunc
	notFound http.Handler
}

// New 创建路由器
func New() *Router {
	return &Router{
		roots:    make(map[string]*node),
		handlers: make(map[string]HandlerFunc),
		notFound: http.HandlerFunc(http.NotFound),
	}
}

// NotFound 设置 404 处理器
func (r *Router) NotFound(h http.Handler) {
	r.notFound = h
}

// Handle 注册路由
func (r *Router) Handle(method, pattern string, h HandlerFunc) {
	if pattern == "" {
		pattern = "/"
	}
	if pattern[0] != '/' {
		pattern = "/" + pattern
	}
	root := r.roots[method]
	if root == nil {
		root = &node{}
		r.roots[method] = root
	}
	root.insert(pattern, nil)
	r.handlers[method+" "+pattern] = h
}

// GET 注册 GET 路由
func (r *Router) GET(pattern string, h HandlerFunc) { r.Handle(http.MethodGet, pattern, h) }

// POST 注册 POST 路由
func (r *Router) POST(pattern string, h HandlerFunc) { r.Handle(http.MethodPost, pattern, h) }

// PUT 注册 PUT 路由
func (r *Router) PUT(pattern string, h HandlerFunc) { r.Handle(http.MethodPut, pattern, h) }

// DELETE 注册 DELETE 路由
func (r *Router) DELETE(pattern string, h HandlerFunc) { r.Handle(http.MethodDelete, pattern, h) }

// ServeHTTP 实现 http.Handler
func (r *Router) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	root := r.roots[req.Method]
	if root == nil {
		r.notFound.ServeHTTP(w, req)
		return
	}
	pattern, params := root.search(req.URL.Path)
	if pattern == "" {
		r.notFound.ServeHTTP(w, req)
		return
	}
	h := r.handlers[req.Method+" "+pattern]
	if h == nil {
		r.notFound.ServeHTTP(w, req)
		return
	}
	h(w, req, params)
}

// node 路由树节点
type node struct {
	pattern  string
	part     string
	children []*node
	isWild   bool
}

func (n *node) insert(pattern string, parts []string) {
	if parts == nil {
		parts = splitPath(pattern)
	}
	if len(parts) == 0 {
		n.pattern = pattern
		return
	}
	head := parts[0]
	child := n.matchChild(head)
	if child == nil {
		child = &node{part: head, isWild: head[0] == ':' || head[0] == '*'}
		n.children = append(n.children, child)
	}
	child.insert(pattern, parts[1:])
}

func (n *node) search(path string) (string, Params) {
	parts := splitPath(path)
	params := Params{}
	cur := n.searchNode(parts, params)
	if cur == nil {
		return "", nil
	}
	return cur.pattern, params
}

func (n *node) searchNode(parts []string, params Params) *node {
	if len(parts) == 0 {
		if n.pattern != "" {
			return n
		}
		return nil
	}
	head := parts[0]
	for _, child := range n.children {
		if child.isWild {
			if child.part[0] == '*' {
				params[strings.TrimPrefix(child.part, "*")] = strings.Join(parts, "/")
				return child
			}
			params[strings.TrimPrefix(child.part, ":")] = head
			if found := child.searchNode(parts[1:], params); found != nil {
				return found
			}
			delete(params, strings.TrimPrefix(child.part, ":"))
			continue
		}
		if child.part == head {
			if found := child.searchNode(parts[1:], params); found != nil {
				return found
			}
		}
	}
	return nil
}

func (n *node) matchChild(part string) *node {
	for _, child := range n.children {
		if child.part == part || child.isWild {
			return child
		}
	}
	return nil
}

func splitPath(path string) []string {
	path = strings.Trim(path, "/")
	if path == "" {
		return nil
	}
	return strings.Split(path, "/")
}
