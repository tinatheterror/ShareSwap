// The page the emailed verification link ends on, for everyone: someone on a phone with the app, someone on a phone without it, and
// someone at a computer. Plain HTML with fixed text (nothing from the request goes into it).

/** The app's own link: shareswap:// is the scheme in app.json, and the email-verified screen re-reads the account. */
export const OPEN_APP_URL = "shareswap://email-verified";

export function emailVerifiedPage(options: { signedIn: boolean }): string {
  const webUrl = options.signedIn ? "/" : "/auth?verified=true";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Email verified | ShareSwap</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f1f5f9; min-height: 100vh;
           display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { background: #fff; border-radius: 20px; padding: 36px 28px; max-width: 420px; width: 100%; text-align: center;
            box-shadow: 0 2px 20px rgba(0,0,0,0.08); }
    .tick { width: 64px; height: 64px; border-radius: 50%; background: #f0fdf4; color: #16a34a; display: flex; align-items: center;
            justify-content: center; margin: 0 auto 20px; font-size: 32px; font-weight: 700; }
    h1 { font-size: 24px; font-weight: 700; color: #1e293b; margin-bottom: 10px; }
    p { font-size: 15px; color: #64748b; line-height: 1.6; margin-bottom: 24px; }
    .btn { display: block; width: 100%; padding: 15px; background: #0D9488; color: #fff; border-radius: 14px; font-size: 16px;
           font-weight: 600; text-decoration: none; margin-bottom: 12px; }
    .btn-outline { background: transparent; color: #0D9488; border: 1.5px solid #0D9488; }
  </style>
</head>
<body>
  <main class="card">
    <div class="tick" aria-hidden="true">&#10003;</div>
    <h1>Email verified &#10003;</h1>
    <p>Thanks! You&#39;ve unlocked more of ShareSwap. To borrow or rent, you&#39;ll also need to verify your account (ID and payment card).</p>
    <a class="btn" href="${OPEN_APP_URL}">Open the app</a>
    <a class="btn btn-outline" href="${webUrl}">Continue on web</a>
  </main>
</body>
</html>`;
}
