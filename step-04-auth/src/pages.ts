/**
 * Minimal self-contained HTML pages for OAuth login and consent
 * when Claude, ChatGPT, or MCP Inspector redirects the user to sign in.
 */

export function renderLoginPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — Stockroom Notes MCP</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 420px; margin: 48px auto; padding: 0 16px; line-height: 1.5; }
    .card { border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { color: #64748b; font-size: 0.9rem; margin: 0 0 16px; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-top: 12px; }
    input { width: 100%; box-sizing: border-box; padding: 10px; margin-top: 4px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 0.95rem; }
    button { width: 100%; margin-top: 16px; padding: 10px 14px; border: 0; border-radius: 8px; background: #0f172a; color: #fff; font-weight: 600; cursor: pointer; font-size: 0.95rem; }
    .link-btn { background: transparent; color: #2563eb; margin-top: 8px; font-weight: 500; }
    .error { color: #dc2626; font-size: 0.85rem; margin-top: 10px; min-height: 1.2em; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1 id="heading">Sign in to Stockroom</h1>
    <p id="subtitle">Sign in to authorize your AI client to access your company's account notes.</p>
    <form id="auth-form">
      <div id="name-wrap" class="hidden">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Hamza" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" />
      <div id="error" class="error" role="alert"></div>
      <button id="submit-btn" type="submit">Sign in</button>
    </form>
    <button id="toggle-mode" class="link-btn" type="button">New here? Create an account</button>
  </div>
  <script>
    let isSignUp = false;
    const form = document.getElementById("auth-form");
    const nameWrap = document.getElementById("name-wrap");
    const nameInput = document.getElementById("name");
    const heading = document.getElementById("heading");
    const submitBtn = document.getElementById("submit-btn");
    const toggleBtn = document.getElementById("toggle-mode");
    const errorEl = document.getElementById("error");

    toggleBtn.addEventListener("click", () => {
      isSignUp = !isSignUp;
      nameWrap.classList.toggle("hidden", !isSignUp);
      nameInput.required = isSignUp;
      heading.textContent = isSignUp ? "Create your Stockroom account" : "Sign in to Stockroom";
      submitBtn.textContent = isSignUp ? "Create account" : "Sign in";
      toggleBtn.textContent = isSignUp ? "Already have an account? Sign in" : "New here? Create an account";
      errorEl.textContent = "";
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorEl.textContent = "";
      submitBtn.disabled = true;

      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;
      const name = nameInput.value.trim();

      const endpoint = isSignUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
      const payload = isSignUp ? { name, email, password } : { email, password };

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errorEl.textContent = data.message || "Authentication failed. Check your details.";
          submitBtn.disabled = false;
          return;
        }

        if (window.location.search) {
          window.location.href = "/api/auth/oauth2/authorize" + window.location.search;
          return;
        }

        document.querySelector(".card").innerHTML =
          "<h1>Signed in</h1><p>Your account is ready. You can return to your AI client.</p>";
      } catch {
        errorEl.textContent = "Network error while signing in.";
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderConsentPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Access — Stockroom Notes MCP</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 440px; margin: 48px auto; padding: 0 16px; line-height: 1.5; }
    .card { border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { color: #64748b; font-size: 0.9rem; margin: 0 0 12px; }
    .meta { background: #f8fafc; color: #0f172a; padding: 12px; border-radius: 8px; font-size: 0.85rem; margin: 12px 0; word-break: break-word; }
    .actions { display: flex; gap: 10px; margin-top: 16px; }
    button { flex: 1; padding: 10px 14px; border: 0; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 0.95rem; }
    .allow { background: #0f172a; color: #fff; }
    .deny { background: #e2e8f0; color: #0f172a; }
    .error { color: #dc2626; font-size: 0.85rem; margin-top: 10px; min-height: 1.2em; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize Stockroom MCP</h1>
    <p>An AI client is requesting access to your Stockroom account notes.</p>
    <div class="meta">
      <div><strong>Client:</strong> <span id="client-id"></span></div>
      <div><strong>Scopes:</strong> <span id="scopes"></span></div>
    </div>
    <div id="error" class="error" role="alert"></div>
    <div class="actions">
      <button id="deny-btn" class="deny" type="button">Deny</button>
      <button id="allow-btn" class="allow" type="button">Authorize</button>
    </div>
  </div>
  <script>
    const params = new URLSearchParams(window.location.search);
    document.getElementById("client-id").textContent = params.get("client_id") || "MCP Client";
    document.getElementById("scopes").textContent = params.get("scope") || "openid profile email";

    const errorEl = document.getElementById("error");
    const allowBtn = document.getElementById("allow-btn");
    const denyBtn = document.getElementById("deny-btn");

    async function submitConsent(accept) {
      allowBtn.disabled = true;
      denyBtn.disabled = true;
      errorEl.textContent = "";
      try {
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            accept,
            oauth_query: window.location.search.slice(1),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) {
          errorEl.textContent = data.message || "Could not process consent.";
          allowBtn.disabled = false;
          denyBtn.disabled = false;
          return;
        }
        window.location.href = data.url;
      } catch {
        errorEl.textContent = "Network error while submitting consent.";
        allowBtn.disabled = false;
        denyBtn.disabled = false;
      }
    }

    allowBtn.addEventListener("click", () => submitConsent(true));
    denyBtn.addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`;
}
