// Package middleware 内嵌中间件集合：日志、恢复、CORS、认证、请求ID
package middleware

import (
	"net/http"
)

// Middleware 通用中间件签名
type Middleware func(http.Handler) http.Handler

// Chain 将多个中间件按顺序套用到 handler 上
// Chain(a, b, c)(h) => a(b(c(h)))
func Chain(middlewares ...Middleware) Middleware {
	return func(final http.Handler) http.Handler {
		for i := len(middlewares) - 1; i >= 0; i-- {
			final = middlewares[i](final)
		}
		return final
	}
}

type ctxKey string

// CtxRequestIDKey 请求ID上下文键
const CtxRequestIDKey ctxKey = "request_id"
