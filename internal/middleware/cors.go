package middleware

import (
	"net/http"
	"strconv"
	"strings"
)

// CORSOptions CORS 配置
type CORSOptions struct {
	AllowOrigins     []string // 允许的来源，"*" 表示全部
	AllowMethods     []string
	AllowHeaders     []string
	AllowCredentials bool
	MaxAge           int // 秒
}

// DefaultCORS 默认 CORS 配置
func DefaultCORS() CORSOptions {
	return CORSOptions{
		AllowOrigins:     []string{"*"},
		AllowMethods:     []string{"GET", "POST", "PUT", "DELETE", "OPTIONS"},
		AllowHeaders:     []string{"Content-Type", "Authorization", "X-Request-ID"},
		AllowCredentials: false,
		MaxAge:           600,
	}
}

// CORS 跨域中间件
func CORS(opts CORSOptions) Middleware {
	allowMethods := strings.Join(opts.AllowMethods, ", ")
	allowHeaders := strings.Join(opts.AllowHeaders, ", ")
	allowOrigin := "*"
	if len(opts.AllowOrigins) == 1 && opts.AllowOrigins[0] != "*" {
		allowOrigin = opts.AllowOrigins[0]
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin == "" {
				origin = "*"
			}
			// 严格白名单匹配
			if allowOrigin != "*" {
				if origin != allowOrigin {
					next.ServeHTTP(w, r)
					return
				}
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
			} else {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			}
			if opts.AllowCredentials {
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			}
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", allowMethods)
				w.Header().Set("Access-Control-Allow-Headers", allowHeaders)
				w.Header().Set("Access-Control-Max-Age", strconv.Itoa(opts.MaxAge))
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
