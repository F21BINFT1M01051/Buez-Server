/**
 * GET /invite/<CODE> — invite landing page. Served by api/referral.js
 * (action "invite") so it doesn't count as an extra Vercel function: the
 * Hobby plan allows at most 12 per deployment.
 *
 * iOS with Buez installed never sees this page: the AASA file covers "/*", so
 * the Universal Link opens the app, which reads the code from the URL.
 * Everyone else gets this page: the code with a copy button, an "Open in Buez"
 * button (buez://invite/<CODE>, which the Android app accepts) and store links.
 */

const { classifyPlatform } = require("../deviceDetect");
const { isKnownCode } = require("./service");
const APP_ICON = require("./appIcon");

const IOS_STORE_URL =
  process.env.IOS_STORE_URL || "https://apps.apple.com/app/id6753902802";
const ANDROID_STORE_URL =
  process.env.ANDROID_STORE_URL ||
  "https://play.google.com/store/apps/details?id=com.adamburg.buez";

const COPY = {
  en: {
    title: "You're invited to Büez",
    subtitle: "Get help or offer help in your neighbourhood. Join with this code and get a free 24-hour Post Boost after your first post or application.",
    codeLabel: "Your invite code",
    copy: "Copy code",
    copied: "Copied!",
    open: "Open in Büez",
    steps: "1. Download Büez  2. Create your account  3. Enter the code when asked",
    invalid: "This invite code isn't valid anymore — you can still join Büez.",
    ios: "Download on the App Store",
    android: "Get it on Google Play",
  },
  de: {
    title: "Du bist zu Büez eingeladen",
    subtitle: "Hilfe finden oder Hilfe anbieten – in deiner Nähe. Tritt mit diesem Code bei und erhalte nach deinem ersten Post oder deiner ersten Bewerbung einen kostenlosen 24-Stunden-Post-Boost.",
    codeLabel: "Dein Einladungscode",
    copy: "Code kopieren",
    copied: "Kopiert!",
    open: "In Büez öffnen",
    steps: "1. Büez herunterladen  2. Konto erstellen  3. Code eingeben, wenn danach gefragt wird",
    invalid: "Dieser Einladungscode ist nicht mehr gültig – du kannst Büez trotzdem beitreten.",
    ios: "Im App Store laden",
    android: "Bei Google Play herunterladen",
  },
  fr: {
    title: "Vous êtes invité(e) sur Büez",
    subtitle: "Trouvez de l'aide ou proposez la vôtre près de chez vous. Inscrivez-vous avec ce code et recevez un Boost de publication gratuit de 24 heures après votre première publication ou candidature.",
    codeLabel: "Votre code d'invitation",
    copy: "Copier le code",
    copied: "Copié !",
    open: "Ouvrir dans Büez",
    steps: "1. Téléchargez Büez  2. Créez votre compte  3. Saisissez le code lorsqu'il vous est demandé",
    invalid: "Ce code d'invitation n'est plus valide — vous pouvez quand même rejoindre Büez.",
    ios: "Télécharger dans l'App Store",
    android: "Disponible sur Google Play",
  },
  it: {
    title: "Sei invitato su Büez",
    subtitle: "Trova aiuto o offri il tuo aiuto vicino a te. Iscriviti con questo codice e ricevi un Boost gratuito di 24 ore dopo il tuo primo post o la tua prima candidatura.",
    codeLabel: "Il tuo codice invito",
    copy: "Copia codice",
    copied: "Copiato!",
    open: "Apri in Büez",
    steps: "1. Scarica Büez  2. Crea il tuo account  3. Inserisci il codice quando richiesto",
    invalid: "Questo codice invito non è più valido — puoi comunque unirti a Büez.",
    ios: "Scarica su App Store",
    android: "Disponibile su Google Play",
  },
  es: {
    title: "Te han invitado a Büez",
    subtitle: "Encuentra ayuda u ofrece la tuya cerca de ti. Únete con este código y recibe un Boost gratuito de 24 horas después de tu primera publicación o solicitud.",
    codeLabel: "Tu código de invitación",
    copy: "Copiar código",
    copied: "¡Copiado!",
    open: "Abrir en Büez",
    steps: "1. Descarga Büez  2. Crea tu cuenta  3. Introduce el código cuando se te pida",
    invalid: "Este código de invitación ya no es válido; aun así puedes unirte a Büez.",
    ios: "Descargar en el App Store",
    android: "Disponible en Google Play",
  },
};

function pickLanguage(acceptLanguage) {
  const langs = String(acceptLanguage || "")
    .toLowerCase()
    .split(",")
    .map((part) => part.trim().slice(0, 2));
  return langs.find((l) => COPY[l]) || "en";
}

function renderPage({ code, lang, platform }) {
  const t = COPY[lang];
  const showIos = platform !== "android";
  const showAndroid = platform !== "ios" && platform !== "ipad";
  const deepLink = code ? `buez://invite/${code}` : "buez://";

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t.title}</title>
  <meta property="og:title" content="${t.title}">
  <meta property="og:description" content="${t.subtitle}">
  <link rel="icon" type="image/png" href="${APP_ICON}">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #141A3D; color: #fff; min-height: 100vh; display: flex;
      align-items: center; justify-content: center; padding: 24px; }
    .card { background: #fff; color: #1B1F3B; border-radius: 24px; padding: 32px 24px;
      max-width: 420px; width: 100%; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
    .logo { display: block; width: 80px; height: 80px; border-radius: 18px; margin: 0 auto 16px;
      box-shadow: 0 6px 18px rgba(37, 50, 117, .25); }
    h1 { font-size: 22px; margin-bottom: 8px; }
    p { color: #5B6180; line-height: 1.5; font-size: 15px; }
    .code-label { margin-top: 24px; font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: #8A90AD; }
    .code { margin: 8px auto 12px; font-size: 32px; font-weight: 700; letter-spacing: .18em;
      color: #253275; background: #EEF0FA; border: 2px dashed #4557B0; border-radius: 14px; padding: 12px; }
    .btn { display: block; width: 100%; padding: 14px; border-radius: 12px; font-weight: 600;
      font-size: 16px; text-decoration: none; margin-top: 10px; border: none; cursor: pointer; }
    .primary { background: #253275; color: #fff; }
    .secondary { background: #EEF0FA; color: #253275; }
    .store { background: #1B1F3B; color: #fff; }
    .steps { margin-top: 18px; font-size: 13px; }
    .invalid { margin-top: 16px; color: #C2333A; }
  </style>
</head>
<body>
  <main class="card">
    <img class="logo" src="${APP_ICON}" alt="Büez" width="80" height="80">
    <h1>${t.title}</h1>
    <p>${t.subtitle}</p>
    ${
      code
        ? `<div class="code-label">${t.codeLabel}</div>
    <div class="code" id="code">${code}</div>
    <button class="btn secondary" id="copy" type="button">${t.copy}</button>
    <a class="btn primary" href="${deepLink}">${t.open}</a>`
        : `<p class="invalid">${t.invalid}</p>`
    }
    ${showIos ? `<a class="btn store" href="${IOS_STORE_URL}">${t.ios}</a>` : ""}
    ${showAndroid ? `<a class="btn store" href="${ANDROID_STORE_URL}">${t.android}</a>` : ""}
    ${code ? `<p class="steps">${t.steps}</p>` : ""}
  </main>
  ${
    code
      ? `<script>
    (function () {
      var btn = document.getElementById("copy");
      btn.addEventListener("click", function () {
        var done = function () { btn.textContent = ${JSON.stringify(t.copied)}; };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(${JSON.stringify(code)}).then(done, done);
        } else {
          var r = document.createRange();
          r.selectNodeContents(document.getElementById("code"));
          var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          document.execCommand("copy"); done();
        }
      });
    })();
  </script>`
      : ""
  }
</body>
</html>`;
}

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).send("Method not allowed");
  }

  let code = null;
  try {
    code = await isKnownCode(req.query.code);
  } catch (error) {
    console.error("[invite] code lookup failed:", error);
  }

  const html = renderPage({
    code,
    lang: pickLanguage(req.headers["accept-language"]),
    platform: classifyPlatform(req.headers["user-agent"]),
  });

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(html);
};
