# Files as hop serves them: slow, refused, and cut off half way. Prints its port.
import http.server, time, threading
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        p = self.path
        if p == '/':
            b = b'<body style="background:#17151d">'
            self.send_response(200); self.send_header('Content-Type', 'text/html'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b); return
        if p.startswith('/refused'):
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        n = 3_900_000
        self.send_response(200); self.send_header('Content-Type', 'video/mp4'); self.send_header('Content-Length', str(n))
        self.send_header('Content-Disposition', 'attachment; filename="lab film.mp4"'); self.end_headers()
        try:
            for i in range(13):
                if p.startswith('/cut') and i == 6: self.connection.close(); return
                self.wfile.write(b'x' * (n // 13)); self.wfile.flush(); time.sleep(0.12)
        except OSError: pass
s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
print(s.server_port, flush=True)
s.serve_forever()
