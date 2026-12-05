# Security Policy

Habblaud is a local app maintained by one person. This policy covers the software in this repository: the Node server, the browser UI, the official Claude Code plugins (`habblaud`, `habblaud-permissoes`, `habblaud-mensagens`), and the installers. It does not promise a formal SLA.

## Supported versions

Only the latest released version is supported (today, the current `1.0.x` release). Older patches and previous minor lines are not maintained separately. Please reproduce the issue on the latest release before reporting.

| Version | Supported |
| ------- | --------- |
| Latest release | Yes |
| Anything older | No — please update |

## Reporting a vulnerability

Please report privately. Do **not** open a public issue, discussion, or pull request that describes the vulnerability, includes a proof of concept, or discusses impact.

Use GitHub private vulnerability reporting:

1. Open this repository on GitHub.
2. Open the **Security and quality** tab (some views still label it **Security**).
3. Choose **Report a vulnerability** and submit the form.

If that button is missing, private reporting may not be enabled yet: open a public issue *only* to ask for a reporting channel, and do not include technical details.

There is no security contact email for this project.

### What to include

- The Habblaud version (the release tag, or the `version` field in `package.json`).
- The affected part (server, UI, a plugin, the optional remote port, Docker, and so on).
- What happens, and why it matters (who can do what, and from where).
- Steps to reproduce, including OS, Node version, Docker or not, and any non-default bind or host settings (`HABBLAUD_HOST`, `HABBLAUD_BIND`, remote setup).
- A patch or a test is welcome, but not required.

### Response

This is a one-person project, so timing will vary. I will try to acknowledge a report within 7 days. I cannot promise a fix date or a severity rating on a fixed schedule.

## Scope

Habblaud listens on `127.0.0.1` by default. Opening it to the network, or turning on the phone/remote port, is optional and documented in the README section **Privacy and security**. Reports are assessed against that model.

**In scope — please report:**

- Cross-site scripting or other injection in the UI.
- Cross-site request forgery, Origin or Host checks that can be bypassed, DNS rebinding, or any way for another site or another local origin to act on the office.
- Features that should stay local-only remaining available when the port is bound to the network.
- Secrets from agent output, logs, or the UI reaching the browser unmasked, or being stored unsafely.
- Authentication or session issues on the optional remote (phone) port, including login bypass.
- Forged plugin or hook events, or approving permissions / running commands without going through the documented safeguards.
- Path traversal or reading files outside the folders Habblaud is supposed to touch.
- The World *client* in this repository sending more off the machine than [docs/world/privacidade.md](docs/world/privacidade.md) describes.

**Out of scope — usually not a vulnerability:**

- The documented local model: any program or person that can open `http://localhost:4747` on the same machine can also answer permission prompts, send messages, or (if `HABBLAUD_PTY=1`) use the interactive terminal. Reports that only demonstrate this are not vulnerabilities.
- Choosing to expose the port (`HABBLAUD_HOST=0.0.0.0` or `HABBLAUD_BIND=0.0.0.0`) or to run the remote port over plain HTTP (`HABBLAUD_REMOTE_INSECURE_HTTP=1`).
- Operational risks already warned about in the README (a weak remote password, or opening the remote port on a network you do not trust).
- Bugs in Claude Code, Codex, OpenCode, or other third-party tools.
- The Habblaud World *server* (it is not this repository). Account appeals and privacy requests for the World service are not handled by this policy.
- Feature requests, or theoretical issues with no practical way to exploit them.

## Coordinated disclosure

Please wait until a fix is released, or until we agree on a date, before publishing details. I will aim to credit the fix in a GitHub security advisory and/or the changelog when that is appropriate.

## Credit

If you want to be credited, say so in the report (a GitHub handle or a name is enough). I will include that credit in the advisory and/or the changelog unless you prefer to stay anonymous.
