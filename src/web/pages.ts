import { approvals, LEVELS, maxCreatableLevel, type Service } from '../access.js';
import type { AllowedEntry, Person, TokenRow } from '../store/store.js';
import { html, type Html } from './html.js';

export const NOT_INVITED = "This Google account isn't invited. Ask the owner to add it.";
export const TOKEN_ONCE = "Copy it now; it won't be shown again.";

const STYLE = `
body{font:16px/1.5 system-ui,sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem;color:#1b1b1f}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.3rem .5rem;border-bottom:1px solid #ddd}
button,.button{font:inherit;padding:.3rem .8rem;cursor:pointer}code{word-break:break-all;background:#f1f1f4;padding:.2rem .4rem}
form.inline{display:inline}.muted{color:#666}.error{color:#a00}
`;

const NEW_PERMISSIONS =
  'This server can now draft, send and label mail, change events and change Drive files. Approve the new permissions to create modify tokens.';
const LEVEL_HELP =
  'read: only reads. modify: also drafts, sends, labels, changes events and files. Sending mail and inviting people always asks the client to confirm first.';

const SERVICES: { service: Service; label: string }[] = [
  { service: 'gmail', label: 'Gmail' },
  { service: 'calendar', label: 'Calendar' },
  { service: 'drive', label: 'Drive' },
];

const day = (d: Date | null): string => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '–');

export function layout(title: string, body: Html): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>${title}</title>
        <style>
          ${STYLE}
        </style>
      </head>
      <body>
        <h1>${title}</h1>
        ${body}
      </body>
    </html>`;
}

const csrfField = (csrf: string): Html => html`<input type="hidden" name="csrf" value="${csrf}" />`;

export const signedOutPage = (): Html =>
  layout(
    'Google MCP',
    html`<p>Sign in once, then create personal tokens for your MCP clients.</p>
      <p><a class="button" href="/auth/google">Sign in with Google</a></p>
      <p class="muted"><a href="/privacy">Privacy</a></p>`,
  );

export const privacyPage = (): Html =>
  layout(
    'Privacy',
    html`<p>
        This server lets people the owner has invited use their own Gmail, Google Calendar and
        Google Drive from their MCP clients. It is run privately and is not open to the public.
      </p>
      <h2>What is stored</h2>
      <ul>
        <li>Your Google account id and email address, and the permissions you approved.</li>
        <li>
          The Google refresh token, encrypted. It lets the server act for you without you signing in
          each time.
        </li>
        <li>
          Your personal tokens: only a hash of each token, its name, its level, and when it was
          created, last used and revoked.
        </li>
        <li>When you were last seen, and the owner's list of invited email addresses.</li>
      </ul>
      <h2>What is not stored</h2>
      <p>
        Mail, events and files are read or changed at Google only when one of your clients asks,
        passed to that client, and not kept. Logs hold person ids, tool names, counts and timings,
        never content, search queries or tokens.
      </p>
      <h2>Where your data goes</h2>
      <p>
        Google data goes only to the MCP clients you give a token to. Those clients, and any AI
        service behind them, are your choice and have their own policies. Nothing is sold, shared
        with anyone else, or used for advertising or to train models.
      </p>
      <p>
        Use of information received from Google APIs adheres to the
        <a href="https://developers.google.com/terms/api-services-user-data-policy"
          >Google API Services User Data Policy</a
        >, including the Limited Use requirements.
      </p>
      <h2>Removing your data</h2>
      <p>
        Sign in and choose <strong>Disconnect Google</strong>. That revokes the server's access at
        Google and deletes everything stored about you, including your tokens. You can also remove
        access from your
        <a href="https://myaccount.google.com/permissions">Google account settings</a>, or ask the
        owner who invited you.
      </p>
      <p><a href="/">Back</a></p>`,
  );

export const messagePage = (title: string, message: string): Html =>
  layout(
    title,
    html`<p>${message}</p>
      <p><a href="/">Back</a></p>`,
  );

export function homePage(opts: {
  person: Person;
  tokens: TokenRow[];
  csrf: string;
  isOwner: boolean;
  error?: string;
}): Html {
  const { person, tokens, csrf, isOwner, error } = opts;
  const max = maxCreatableLevel(person.scopes);
  const maxIndex = max === undefined ? -1 : LEVELS.indexOf(max);
  const granted = approvals(person.scopes);
  const services = SERVICES.map(({ service, label }) => ({ label, ...granted[service] }));
  const missingRead = services.some((s) => !s.read);
  const missingModify = services.some((s) => !s.modify);
  return layout(
    'Google MCP',
    html`<p>Signed in as <strong>${person.email}</strong>.</p>
      ${error ? html`<p class="error">${error}</p>` : ''}
      <h2>Google access</h2>
      <ul>
        ${services.map(
          (s) =>
            html`<li>
              ${s.label}: ${s.read ? html`read ✓, modify ${s.modify ? '✓' : '✗'}` : 'not approved'}
            </li>`,
        )}
      </ul>
      ${missingModify ? html`<p>${NEW_PERMISSIONS}</p>` : ''}
      ${
        missingRead || missingModify
          ? html`<p><a href="/auth/google">Approve the new permissions</a></p>`
          : ''
      }
      <h2>Tokens</h2>
      ${
        tokens.length === 0
          ? html`<p class="muted">No tokens yet.</p>`
          : html`<table>
              <tr>
                <th>Name</th>
                <th>Level</th>
                <th>Created</th>
                <th>Last used</th>
                <th>Revoked</th>
                <th></th>
              </tr>
              ${tokens.map(
                (t) =>
                  html`<tr>
                    <td>${t.name}</td>
                    <td>${t.level}</td>
                    <td>${day(t.createdAt)}</td>
                    <td>${day(t.lastUsedAt)}</td>
                    <td>${day(t.revokedAt)}</td>
                    <td>
                      ${
                        t.revokedAt
                          ? ''
                          : html`<form class="inline" method="post" action="/tokens/${t.id}/revoke">
                              ${csrfField(csrf)}<button>Revoke</button>
                            </form>`
                      }
                    </td>
                  </tr>`,
              )}
            </table>`
      }
      <h3>Create a token</h3>
      <form method="post" action="/tokens">
        ${csrfField(csrf)}
        <p>
          <label>Name <input name="name" required minlength="1" maxlength="64" /></label>
        </p>
        <p>
          <label
            >Level
            <select name="level">
              ${LEVELS.map((l, i) =>
                i > maxIndex
                  ? html`<option value="${l}" disabled>${l}</option>`
                  : html`<option value="${l}">${l}</option>`,
              )}
            </select></label
          >
        </p>
        <p class="muted">${LEVEL_HELP}</p>
        <p><button>Create token</button></p>
      </form>
      <h2>Account</h2>
      <form class="inline" method="post" action="/logout">
        ${csrfField(csrf)}<button>Log out</button>
      </form>
      <form class="inline" method="post" action="/disconnect">
        ${csrfField(csrf)}<button>Disconnect Google</button>
      </form>
      ${isOwner ? html`<p><a href="/admin">Allow-list</a></p>` : ''}`,
  );
}

export const newTokenPage = (token: string): Html =>
  layout(
    'Token created',
    html`<p>${TOKEN_ONCE}</p>
      <p><code>${token}</code></p>
      <p><a href="/">Back</a></p>`,
  );

export function adminPage(opts: {
  entries: AllowedEntry[];
  ownerEmail: string;
  csrf: string;
  error?: string;
}): Html {
  const { entries, ownerEmail, csrf, error } = opts;
  return layout(
    'Allow-list',
    html`${error ? html`<p class="error">${error}</p>` : ''}
      <table>
        <tr>
          <th>Email</th>
          <th>Signed in</th>
          <th>Last seen</th>
          <th></th>
        </tr>
        ${entries.map(
          (e) =>
            html`<tr>
              <td>${e.email}</td>
              <td>${e.person ? 'yes' : 'no'}</td>
              <td>${day(e.person?.lastSeenAt ?? null)}</td>
              <td>
                ${
                  e.email === ownerEmail
                    ? html`<span class="muted">owner</span>`
                    : html`<form class="inline" method="post" action="/admin/remove">
                        ${csrfField(csrf)}<input
                          type="hidden"
                          name="email"
                          value="${e.email}"
                        /><button>Remove</button>
                      </form>`
                }
              </td>
            </tr>`,
        )}
      </table>
      <h2>Add an email</h2>
      <form method="post" action="/admin/allow">
        ${csrfField(csrf)}
        <p><input type="email" name="email" required /> <button>Add</button></p>
      </form>
      <p><a href="/">Back</a></p>`,
  );
}
