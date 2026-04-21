// Simple local server that serves static files and handles PUT requests
// to save schedule.json and guidelines.json back to disk.
//
// Usage:  node scripts/server.js
// Then open http://localhost:3000 in your browser.

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = 3000;
const ROOT = path.join(__dirname, "..");

// MIME types for static files
const MIME = {
  ".html": "text/html",
  ".css":  "text/css",
  ".js":   "application/javascript",
  ".json": "application/json",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
};

// Files that can be written via PUT
const WRITABLE = ["/data/schedule.json", "/data/guidelines.json"];

const server = http.createServer((req, res) => {
  // Handle PUT requests for writable data files
  if (req.method === "PUT" && WRITABLE.includes(req.url)) {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      const filePath = path.join(ROOT, req.url);
      fs.writeFile(filePath, body, "utf8", err => {
        if (err) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("Error saving file");
          console.error("Save error:", err);
        } else {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("OK");
        }
      });
    });
    return;
  }

  // Serve static files
  let filePath = req.url === "/" ? "/index.html" : req.url;
  filePath = path.join(ROOT, filePath);

  const ext = path.extname(filePath);
  const contentType = MIME[ext] || "application/octet-stream";

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } else {
      res.writeHead(200, { "Content-Type": contentType });
      res.end(data);
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Allergy Food Log running at http://localhost:${PORT}`);
  console.log(`On your phone (same WiFi): http://192.168.4.153:${PORT}`);
});
