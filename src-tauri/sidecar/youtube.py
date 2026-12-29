import sys, os, json, time, base64, hashlib, secrets, webbrowser, re
import http.client, urllib.request, urllib.parse, urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer
sys.stdout.reconfigure(encoding="utf-8")
def emit(**k): print(json.dumps(k, ensure_ascii=False), flush=True)

CID, CSEC = os.environ.get("DC_YT_ID", ""), os.environ.get("DC_YT_SECRET", "")
AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/youtube.upload"
CHUNK = 8 * 1024 * 1024                      # múltiplo de 256 KB (exigência do upload resumível)

def post_form(url, data):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode(),
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}")

def save_json(path, d):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: json.dump(d, f)
    os.replace(tmp, path)

def do_auth(path):
    verifier = secrets.token_urlsafe(64)[:96]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state, got = secrets.token_urlsafe(16), {}
    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if "code" in q or "error" in q:
                got["q"] = q
                self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.end_headers()
                self.wfile.write("<h3>Pode fechar esta aba e voltar ao Dash Clipper.</h3>".encode("utf-8"))
            else:
                self.send_response(404); self.end_headers()       # favicon etc.
        def log_message(self, *a): pass
    srv = HTTPServer(("127.0.0.1", 0), H); srv.timeout = 1
    redirect = f"http://127.0.0.1:{srv.server_address[1]}"
    webbrowser.open(AUTH + "?" + urllib.parse.urlencode({
        "client_id": CID, "redirect_uri": redirect, "response_type": "code", "scope": SCOPE,
        "code_challenge": challenge, "code_challenge_method": "S256", "state": state,
        "access_type": "offline", "prompt": "consent"}))
    t0 = time.time()
    while "q" not in got and time.time() - t0 < 180: srv.handle_request()
    srv.server_close()
    q = got.get("q")
    if not q: raise RuntimeError("tempo esgotado esperando a autorização no navegador")
    if "error" in q: raise RuntimeError("autorização negada: " + q["error"][0])
    if q.get("state", [""])[0] != state: raise RuntimeError("resposta de autorização inválida (state)")
    r = post_form(TOKEN, {"client_id": CID, "client_secret": CSEC, "code": q["code"][0], "code_verifier": verifier,
                          "redirect_uri": redirect, "grant_type": "authorization_code"})
    if "refresh_token" not in r: raise RuntimeError("o Google não devolveu refresh_token; tente conectar de novo")
    save_json(path, {"refresh_token": r["refresh_token"], "access_token": r["access_token"],
                     "exp": time.time() + r.get("expires_in", 3600) - 60})
    emit(type="result", ok=True)

def access_token(path):
    d = json.load(open(path, encoding="utf-8"))
    if d.get("access_token") and d.get("exp", 0) > time.time(): return d["access_token"]
    try:
        r = post_form(TOKEN, {"client_id": CID, "client_secret": CSEC, "refresh_token": d["refresh_token"],
                              "grant_type": "refresh_token"})
    except RuntimeError as e:
        if "invalid_grant" in str(e): raise RuntimeError("autorização expirou ou foi revogada; reconecte a conta")
        raise
    d["access_token"], d["exp"] = r["access_token"], time.time() + r.get("expires_in", 3600) - 60
    save_json(path, d); return d["access_token"]

def raw(method, url, headers, body=b"", timeout=120):
    """http.client direto: o urllib trata o 308 do upload resumível como redirect."""
    u = urllib.parse.urlparse(url)
    c = http.client.HTTPSConnection(u.netloc, timeout=timeout)
    try:
        c.request(method, u.path + ("?" + u.query if u.query else ""), body=body, headers=headers)
        r = c.getresponse(); data = r.read()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, data
    finally: c.close()

def friendly(status, data):
    t = data.decode("utf-8", "replace")
    if "quotaExceeded" in t: return "cota diária da API do YouTube esgotada; tente amanhã"
    if "uploadLimitExceeded" in t: return "limite diário de uploads do canal atingido"
    if "youtubeSignupRequired" in t: return "a conta Google não tem canal do YouTube"
    return f"HTTP {status}: {t[:300]}"

def make_meta(m):
    clean = lambda s: re.sub(r"[<>\x00-\x1f]", " ", str(s or "")).strip()
    title = clean(m.get("caption")) or "Short"
    tags = clean(m.get("hashtags"))
    if "#shorts" not in (title + " " + tags).lower(): tags = (tags + " #Shorts").strip()
    if len(title) > 100: title = title[:100].rsplit(" ", 1)[0]
    desc = (clean(m.get("caption")) + "\n\n" + tags).strip()[:4900]
    return {"snippet": {"title": title, "description": desc, "categoryId": "22"},
            "status": {"privacyStatus": m["privacy"], "selfDeclaredMadeForKids": False}}

def do_upload(task):
    video, size = task["video"], os.path.getsize(task["video"])
    tok = access_token(task["token_path"])
    st, hd, data = raw("POST",
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        {"Authorization": "Bearer " + tok, "Content-Type": "application/json; charset=UTF-8",
         "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": str(size)},
        json.dumps(make_meta(task["meta"])).encode("utf-8"), 60)
    if st != 200 or "location" not in hd: raise RuntimeError(friendly(st, data))
    loc, pos = hd["location"], 0
    with open(video, "rb") as f:
        while pos < size:
            f.seek(pos); chunk = f.read(CHUNK); end = pos + len(chunk) - 1
            for attempt in range(6):
                try:
                    st, hd, data = raw("PUT", loc, {"Content-Length": str(len(chunk)),
                        "Content-Range": f"bytes {pos}-{end}/{size}", "Content-Type": "video/mp4"}, chunk)
                except (OSError, http.client.HTTPException):
                    st, data = 599, b""                      # falha de rede: cai no retry
                if st in (200, 201):
                    emit(type="progress", stage="uploading", pct=100)
                    emit(type="result", video_id=json.loads(data)["id"]); return
                if st == 308:                                # pedaço aceito
                    rng = hd.get("range")
                    pos = int(rng.split("-")[1]) + 1 if rng else 0
                    break
                if st in (500, 502, 503, 504, 599) and attempt < 5:
                    time.sleep(2 ** attempt)
                    try:                                     # pergunta ao servidor até onde ele recebeu
                        s2, h2, d2 = raw("PUT", loc, {"Content-Length": "0", "Content-Range": f"bytes */{size}"}, b"", 30)
                    except (OSError, http.client.HTTPException): continue
                    if s2 in (200, 201):
                        emit(type="result", video_id=json.loads(d2)["id"]); return
                    if s2 == 308:
                        r2 = h2.get("range"); pos = int(r2.split("-")[1]) + 1 if r2 else 0
                        f.seek(pos); chunk = f.read(CHUNK); end = pos + len(chunk) - 1
                    continue
                raise RuntimeError(friendly(st, data))
            else:
                raise RuntimeError("falha de rede repetida durante o upload")
            emit(type="progress", stage="uploading", pct=min(99, int(100 * pos / size)))
    raise RuntimeError("upload terminou sem confirmação do YouTube")

if __name__ == "__main__":
    try:
        if not CID or not CSEC: raise RuntimeError("Client ID/Secret não configurados")
        if sys.argv[1] == "auth": do_auth(sys.argv[2])
        elif sys.argv[1] == "upload": do_upload(json.load(open(sys.argv[2], encoding="utf-8")))
    except Exception as e:
        msg = str(e)[:400]
        for s in (CSEC, CID):
            if s: msg = msg.replace(s, "***")
        emit(type="error", msg=msg); sys.exit(1)
