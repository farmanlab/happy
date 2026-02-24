import { type Fastify } from "../types";

export function terminalConnectRoutes(app: Fastify) {
    // Serve the terminal connect approval page
    // This replaces the web app's /terminal/connect screen for standalone server deployments
    app.get('/terminal/connect', async (_request, reply) => {
        reply.type('text/html').send(terminalConnectHtml);
    });
}

const terminalConnectHtml = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Connect Terminal — Happy</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0a0a0a;
    color: #e5e5e5;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .container {
    max-width: 420px;
    width: 100%;
    padding: 24px;
    text-align: center;
  }
  h1 {
    font-size: 22px;
    font-weight: 600;
    margin-bottom: 8px;
    color: #fff;
  }
  .subtitle {
    font-size: 14px;
    color: #888;
    margin-bottom: 32px;
    line-height: 1.5;
  }
  .qr-container {
    background: #fff;
    border-radius: 16px;
    padding: 24px;
    display: inline-block;
    margin-bottom: 24px;
  }
  #qr-canvas { display: block; }
  .deeplink {
    display: inline-block;
    background: #1a1a2e;
    color: #7c8aff;
    text-decoration: none;
    padding: 12px 24px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 500;
    margin-bottom: 24px;
    transition: background 0.15s;
  }
  .deeplink:hover { background: #252540; }
  .status {
    font-size: 14px;
    color: #888;
    margin-top: 8px;
  }
  .status.polling { color: #f0ad4e; }
  .status.success { color: #5cb85c; }
  .status.error { color: #d9534f; }
  .spinner {
    display: inline-block;
    width: 14px;
    height: 14px;
    border: 2px solid #555;
    border-top-color: #f0ad4e;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    vertical-align: middle;
    margin-right: 6px;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .error-container {
    background: #1a1a1a;
    border: 1px solid #333;
    border-radius: 12px;
    padding: 32px 24px;
  }
  .error-container h1 { color: #d9534f; }
  .success-check {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: #1a2e1a;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 16px;
  }
  .success-check svg { width: 32px; height: 32px; }
</style>
</head>
<body>
<div class="container" id="app">
  <!-- Content injected by JS -->
</div>

<script>
(function() {
  const app = document.getElementById('app');
  const hash = window.location.hash;

  // Extract public key from #key=...
  if (!hash || !hash.startsWith('#key=')) {
    app.innerHTML = '<div class="error-container">'
      + '<h1>Invalid Link</h1>'
      + '<p class="subtitle">No terminal public key found in the URL.<br>Please use the link provided by the CLI.</p>'
      + '</div>';
    return;
  }

  const publicKeyB64Url = hash.substring(5);
  // Clear hash from URL for security
  window.history.replaceState(null, '', window.location.pathname + window.location.search);

  // Convert base64url to standard base64
  const publicKeyB64 = publicKeyB64Url.replace(/-/g, '+').replace(/_/g, '/');

  // Deep link for mobile app
  const deepLink = 'happy://terminal?' + publicKeyB64Url;

  // Render page
  app.innerHTML = '<h1>Connect Terminal</h1>'
    + '<p class="subtitle">A terminal (CLI) is requesting access to your account.<br>Scan the QR code with the Happy mobile app to approve.</p>'
    + '<div class="qr-container"><canvas id="qr-canvas"></canvas></div>'
    + '<br>'
    + '<a class="deeplink" href="' + deepLink + '">Open in Happy App</a>'
    + '<div class="status polling" id="status"><span class="spinner"></span>Waiting for approval...</div>';

  // Generate QR code
  generateQR(deepLink);

  // Start polling
  pollAuthStatus(publicKeyB64);

  // --- QR Code Generator (minimal, self-contained) ---
  function generateQR(text) {
    const canvas = document.getElementById('qr-canvas');
    if (!canvas) return;
    // Use a simple approach: load qrcode lib from CDN
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/qrcode@1.5.4/build/qrcode.min.js';
    script.onload = function() {
      QRCode.toCanvas(canvas, text, {
        width: 240,
        margin: 0,
        color: { dark: '#000000', light: '#ffffff' }
      });
    };
    script.onerror = function() {
      // Fallback: just show the link
      var container = document.querySelector('.qr-container');
      if (container) {
        container.innerHTML = '<p style="color:#333;font-size:13px;max-width:240px;word-break:break-all;">QR code unavailable. Use the link below.</p>';
      }
    };
    document.head.appendChild(script);
  }

  // --- Poll auth status ---
  function pollAuthStatus(publicKey) {
    var statusEl = document.getElementById('status');
    var interval = setInterval(function() {
      fetch('/v1/auth/request/status?publicKey=' + encodeURIComponent(publicKey))
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data.status === 'authorized') {
            clearInterval(interval);
            showSuccess();
          } else if (data.status === 'not_found') {
            clearInterval(interval);
            showError('Auth request not found. The request may have expired. Please try again from the CLI.');
          }
          // 'pending' → keep polling
        })
        .catch(function() {
          // Network error, keep trying
        });
    }, 2000);
  }

  function showSuccess() {
    app.innerHTML = '<div class="success-check">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="#5cb85c" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
      + '</div>'
      + '<h1>Connected!</h1>'
      + '<p class="subtitle">The terminal has been authorized. You can close this page and return to the CLI.</p>'
      + '<div class="status success">Authentication complete</div>';
  }

  function showError(msg) {
    var statusEl = document.getElementById('status');
    if (statusEl) {
      statusEl.className = 'status error';
      statusEl.innerHTML = msg;
    }
  }
})();
</script>
</body>
</html>`;
