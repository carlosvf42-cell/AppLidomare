/**
 * Correos de acceso (invitación y recuperación). Plantilla de marca
 * existente; el texto se escapa y el enlace se construye en servidor.
 * En tests se inyecta un Mailer falso: nunca se envían correos reales.
 */
import { Resend } from "resend";

export type Mail = { to: string; subject: string; html: string };
export interface Mailer {
  send(mail: Mail): Promise<{ ok: boolean; error?: string }>;
}

export function resendMailer(): Mailer {
  return {
    async send(mail) {
      const key = process.env.RESEND_API_KEY;
      if (!key) return { ok: false, error: "RESEND_API_KEY no configurada" };
      const { error } = await new Resend(key).emails.send({
        from: "Lidomare Health App <noreply@antifragil.net>",
        ...mail,
      });
      return error ? { ok: false, error: error.message } : { ok: true };
    },
  };
}

type EmailCopy = {
  title: string;
  eyebrow: string;
  heading: string;
  body: string;
  cta: string;
  footnote: string;
  url: string;
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}
function escAttr(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error("URL de correo no segura");
  return esc(u.toString());
}

export function inviteEmail(to: string, url: string): Mail {
  return {
    to,
    subject: "Tu acceso a Lidomare Health App",
    html: brandedEmail({
      title: "Tu acceso a Lidomare",
      eyebrow: "Bienvenido",
      heading: "Tu acceso a Lidomare Health App",
      body: "Tu entrenador te ha dado acceso a Lidomare. Pulsa el botón para crear tu contraseña y entrar.",
      cta: "Crear mi contraseña",
      footnote: "Si no esperabas este email, puedes ignorarlo. El enlace caduca en 24 horas y solo sirve una vez.",
      url,
    }),
  };
}

export function recoveryEmail(to: string, url: string): Mail {
  return {
    to,
    subject: "Restablece tu contraseña de Lidomare",
    html: brandedEmail({
      title: "Restablecer contraseña",
      eyebrow: "Acceso",
      heading: "Restablece tu contraseña",
      body: "Hemos recibido una solicitud para cambiar tu contraseña. Puedes abrir el enlace en cualquier dispositivo.",
      cta: "Cambiar contraseña",
      footnote: "Si no lo has pedido tú, ignora este email: tu contraseña no cambia. El enlace caduca pronto y solo sirve una vez.",
      url,
    }),
  };
}

function brandedEmail(c: EmailCopy): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(c.title)}</title>
</head>
<body style="margin:0;padding:0;background:#050505;font-family:system-ui,-apple-system,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#050505;padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0"
               style="max-width:430px;background:#080808;border-radius:16px;overflow:hidden;border:1px solid #1a1a1a;">

          <!-- Header with logo -->
          <tr>
            <td style="padding:40px 32px 32px;text-align:center;border-bottom:1px solid #141414;">
              <!-- LIDOMARE SVG logo (inline) -->
              <svg width="160" height="36" viewBox="0 0 220 44" xmlns="http://www.w3.org/2000/svg">
                <text x="0" y="32" font-family="system-ui,sans-serif" font-size="28"
                      font-weight="300" letter-spacing="6" fill="#f0f0f0">LIDO</text>
                <text x="84" y="32" font-family="system-ui,sans-serif" font-size="28"
                      font-weight="300" letter-spacing="6" fill="#2abfbf">O</text>
                <text x="108" y="32" font-family="system-ui,sans-serif" font-size="28"
                      font-weight="300" letter-spacing="6" fill="#f0f0f0">MARE</text>
              </svg>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:36px 32px;">
              <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.25em;text-transform:uppercase;color:#2abfbf;">
                ${esc(c.eyebrow)}
              </p>
              <h1 style="margin:0 0 16px;font-size:22px;font-weight:300;color:#f0f0f0;line-height:1.3;">
                ${esc(c.heading)}
              </h1>
              <p style="margin:0 0 32px;font-size:14px;font-weight:300;color:#888;line-height:1.7;">
                ${esc(c.body)}
              </p>

              <!-- CTA button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${escAttr(c.url)}"
                       style="display:inline-block;padding:16px 40px;background:#2abfbf;color:#080808;
                              font-size:12px;font-weight:600;letter-spacing:0.2em;text-transform:uppercase;
                              text-decoration:none;border-radius:8px;">
                      ${esc(c.cta)}
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin:32px 0 0;font-size:11px;color:#444;text-align:center;line-height:1.6;">
                ${esc(c.footnote)}
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 32px;border-top:1px solid #141414;text-align:center;">
              <p style="margin:0;font-size:10px;color:#2a2a2a;letter-spacing:0.15em;">
                © ${new Date().getFullYear()} LIDOMARE · PLAYAMAR, TORREMOLINOS
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
