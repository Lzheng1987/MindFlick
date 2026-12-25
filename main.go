// Package main 入口：内嵌 HTML、中间件、SQLite 数据库，启动 HTTP 服务
package main

import (
	"context"
	"embed"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"naotu/internal/db"
	"naotu/internal/handler"
	"naotu/internal/mcp"
	"naotu/internal/middleware"
	"naotu/internal/router"
)

//go:embed all:web
var webFS embed.FS

func main() {
	addr := flag.String("addr", ":10007", "HTTP 监听地址")
	dbPath := flag.String("db", "naotu.db", "SQLite 数据库文件路径")
	mcpStdio := flag.Bool("mcp-stdio", false, "以 MCP stdio 模式运行（JSON-RPC 走 stdin/stdout，不启动 HTTP 服务）")
	flag.Parse()

	// 1. 打开内嵌数据库（配置现已按用户存储在数据库中）
	if err := db.Open(*dbPath); err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer db.Close()
	log.Printf("数据库已就绪: %s", *dbPath)

	// MCP stdio 模式：供本地 MCP 客户端以命令方式接入（如 Claude Desktop、Cline）
	if *mcpStdio {
		log.Printf("MCP stdio 模式已启动，等待客户端连接...")
		if err := mcp.ServeStdio(); err != nil {
			log.Printf("MCP stdio 退出: %v", err)
		}
		return
	}

	// 2. 路由注册
	r := router.New()
	handler.NewMindMapHandler().Register(r)
	handler.NewTTSHandler().Register(r)
	handler.NewConfigHandler().Register(r)
	handler.NewUploadHandler().Register(r)
	handler.NewAIHandler().Register(r)

	// 3. 静态资源（前端 HTML/CSS/JS 通过 go:embed 提供）
	staticFS, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("静态资源初始化失败: %v", err)
	}
	fileServer := http.FileServer(http.FS(staticFS))

	// 4. 组装中间件链
	chain := middleware.Chain(
		middleware.Recover(log.Default()),
		middleware.Logger(log.Default()),
		middleware.CORS(middleware.DefaultCORS()),
	)

	mux := http.NewServeMux()
	// MCP 服务（SSE 端点：/mcp/sse、/mcp/message）
	mcpHandler, err := mcp.NewSSEHandler()
	if err != nil {
		log.Fatalf("初始化 MCP 服务失败: %v", err)
	}
	// 视频导出播放页：/mcp/play/<id>（须先于 /mcp/ 注册，ServeMux 按最长前缀匹配）
	mux.HandleFunc("/mcp/play/", func(w http.ResponseWriter, req *http.Request) {
		data, rerr := fs.ReadFile(staticFS, "mcp.html")
		if rerr != nil {
			http.Error(w, "mcp.html not found", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(data)
	})
	mux.Handle("/mcp/", mcpHandler)
	// API 路由
	mux.Handle("/api/", r)
	// 上传文件（背景音乐等）
	mux.Handle("/uploads/", http.StripPrefix("/uploads/", http.FileServer(http.Dir("uploads"))))
	// 静态资源：/static/* 对应 web/ 下文件
	mux.Handle("/static/", http.StripPrefix("/static/", fileServer))
	// 根路径返回 index.html（直接从内嵌 FS 读取，避免重定向）
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		data, err := fs.ReadFile(staticFS, "index.html")
		if err != nil {
			http.Error(w, "index.html not found", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(data)
	})

	server := &http.Server{
		Addr:         *addr,
		Handler:      chain(mux),
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 360 * time.Second, // 须大于 AI/LLM 调用超时(120s)+429重试时间，否则长请求会被提前断开
		IdleTimeout:  120 * time.Second,
	}

	// 5. 优雅启停
	go func() {
		log.Printf("脑图服务已启动: http://localhost%s", *addr)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("服务启动失败: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	log.Println("正在关闭服务...")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("强制关闭: %v", err)
	}
	log.Println("服务已退出")
}
