# Plan: Antigravity CLI in the office

## What Sean asked for

Show Antigravity (the `agy` CLI) in the office the same way as the other agent tools, including nested runs: an `agy -p` review started from inside another agent's session should appear as that session's coworker, with an Antigravity badge.

## What we found

- Antigravity keeps its data in an `antigravity-cli` folder in the user's home (under `.gemini`).
  - Each conversation is a small SQLite database: `conversations/<id>.db`. It holds everything the office needs:
    - the working folder (in its metadata), and
    - one row per step: the prompt, each model reply and each tool call (for example `run_command` with its command line, or `read_file` with its path). Each step has a type, a status and a start time.
  - The contents are in a compact binary format (protocol buffers), with plain text inside.
  - The same folder also holds sign-in, settings and log files. The reader never opens them. It only needs the `conversations/` folder.
- The databases use SQLite's write-ahead log, a side file named `<id>.db-wal`. Opening a database in place, even read-only, can create more side files next to it. So the reader copies the database (and its `-wal` file, if there is one) into a private temporary folder of its own and reads the copy. Antigravity's folder is never written to.
- Node's built-in `node:sqlite` can read these databases, so the server keeps having no runtime dependencies. It works without a flag from Node 22.13. The repo allows Node 22.12, so the reader loads it only when the server starts and checks it is there; where it is missing, the reader switches itself off with one log line and the rest of the server runs as usual.
- **No tool is linked to its parent today.** A Copilot or Codex run started from inside another agent's session shows up as a separate, unrelated character. Only an agent's own built-in subagents (and Codex's own spawned threads) appear as coworkers.
- For the office's default agent tool, Habblaud already knows which shell commands each session is waiting on (the `shells` list built from its transcript), with the command and start time. A running `agy -p ...` or a wrapper script that such a session started is therefore already visible to the server. Codex and Copilot sessions don't have this list.
- The live terminal view, history playback and the deliveries list all read text transcripts line by line. Antigravity has no text transcript, so they can't be reused as they are.
- Habblaud World only accepts the two existing tool names. Like Copilot, Antigravity has to stay out of World packets.

## What we'll change

1. **A new Antigravity reader** in `server/sources/antigravity/`, modelled on the Copilot reader (`accounts.ts`, `files.ts`, `steps.ts`, `source.ts`, `history.ts`).
   - It finds Antigravity folders from the default `antigravity-cli` folder, or from a new `HABBLAUD_ANTIGRAVITY_DIRS` list (one folder per account, for example another user's on a shared machine). `HABBLAUD_ANTIGRAVITY=0` switches it off.
   - It reads only `conversations/<id>.db` and `conversations/<id>.db-wal`. Nothing else in Antigravity's folder is opened.
   - It reads copies, never the files in place. A conversation is copied and re-read only when its file size or change time moves. Each copy is deleted as soon as it has been read, and the temporary folder is removed when the server stops, so at most one conversation's copy (a few MB) exists at a time.
   - A small built-in decoder pulls out the working folder, step type, status, start time, tool name and the tool's main argument (command line, file path). Anything it doesn't recognise is skipped, never an error.
   - Checked by: new tests next to each file, using small made-up databases built in the test (no real conversations go in the repo), and a test that the original folder is unchanged after a read.
2. **Steps to office activity.**
   - The working folder sets the room. The first prompt is the character's title.
   - A tool step shows as working, with the tool and its command or file as the activity line.
   - A step that is not finished, or a conversation file written in the last 5 seconds, means working. A finished model reply as the last step means idle.
   - A conversation that has been idle and unchanged for 30 minutes leaves the office.
   - Token counts are shown only if the step records carry them in a form we can confirm on real data. Otherwise none are shown, and the day stats treat Antigravity like Copilot (no cost estimate).
   - The history list shows past Antigravity conversations (title, folder, time). Opening one shows its summary only, not a playback.
   - Checked by: step tests for each case, including unknown step types, broken records and a database that changes mid-read.
3. **Nested runs: Antigravity as a coworker** (for sessions of the office's default agent tool, which already track their shell commands).
   - An Antigravity conversation becomes a coworker of such a session (or of one of its subagents) when all of these hold:
     - that session is waiting on a shell command right now,
     - the conversation started no earlier than 5 seconds before that command was sent, and while it is still running, and
     - the conversation's working folder is the session's own folder, or appears in the command text (with `~` and `$HOME` understood).
   - If more than one command could match, the most recent one wins, and each conversation joins at most one session.
   - A new conversation is held back for up to 3 seconds before it is shown on its own, so that a parent whose transcript is a moment late can still claim it. No character arrives and leaves just to be replaced.
   - Once a conversation has joined a session it stays that session's coworker. When the command finishes, the coworker is marked done and leaves like other subagents, and the conversation is never shown again on its own.
   - The coworker carries the ANTIGRAVITY tag and the Antigravity account chip, and shows the same live activity as a top-level one.
   - If a command runs `agy` itself (also after `cd ... &&`, `env` or `NAME=value` in front) but no conversation can be seen (for example in Docker without the Antigravity folder mounted), a coworker with the ANTIGRAVITY tag and the command as its title is still shown, without live activity, using the parent's account chip. This part runs whenever the Antigravity switch is on, even with no Antigravity folder.
   - Shell commands are stored shortened to 300 characters. A folder that only appears after that point can't be matched by text; the folder match still works when the run uses the session's own folder.
   - So that a coworker can use a different tool and account from its parent, the office's "add subagent" step gets an optional tool and account. Nothing changes for existing subagents. The check that tells the office's plugin which coworkers belong to its own session is fixed so a coworker on another account still counts.
   - Checked by: tests for matching by folder, by command text, two runs in one folder, a command that ends, a conversation that shows up before its parent's transcript does, the placeholder coworker, and the plugin's own-session check.
4. **Wiring.**
   - Register the reader in `server/index.ts` next to the Copilot one, with an `antigravity` switch in `server/config.ts`.
   - Add `antigravity` to the agent-tool type and handle it everywhere the code now splits the tools: account detection, messages and approvals ("not available for Antigravity"), day stats and their saved files, history, the composer, the terminal and drawer, the usage card, the character overlay and the plugin summary.
   - Checked by: `npm run typecheck`, `npm test` and `npm run build`.
5. **Screen.**
   - An ANTIGRAVITY tag on characters and an account chip with its own shape and colour for each Antigravity folder, built the same way as the Copilot ones.
   - The usage card says Antigravity writes no usage-limit data to its files, so there is no usage bar and no setup steps.
   - The live terminal view and deliveries say they aren't available for Antigravity.
   - Checked by: client tests (`provider.test.ts`, `usage-source.test.ts`, history and day stats tests).
6. **Habblaud World.** Antigravity agents, coworkers and their tokens are left out of World packets until the world server accepts the tool. They are never reported as another tool. `docs/world/privacidade.md` says so next to Copilot. Checked by: World projection and token tests.
7. **Docker.** `scripts/docker-up.ts` mounts each Antigravity folder's `conversations/` folder (and nothing else) read-only at `/antigravity/<account>/conversations`, with the same symlink check as Copilot. It passes `HABBLAUD_ANTIGRAVITY_DIRS` and the accounts' host folders in `HABBLAUD_ACCOUNTS`. `docker-compose.yml` passes `HABBLAUD_ANTIGRAVITY`. Read-only mounts are enough because the reader works on copies in its own small temporary folder. Checked by: the docker-up tests.
8. **Words and docs.**
   - Every new visible text is translated in all four languages (`npm run i18n:check` shows none missing).
   - An "Antigravity" section goes in each of the four READMEs and in `server/README.md`, including how coworkers are matched and what isn't available.
   - A `CHANGELOG.md` entry goes under Unreleased.
9. **Real-run check.** Before final approval, a real one-shot Antigravity run is started from an agent session on this Mac while Habblaud runs from this branch. We check that it appears as that session's coworker with the tag and live activity, and leaves when it ends. The result goes in the final report.

## Who's on it

Research (done), an Engineer, QA, a Security Officer, a second security reviewer (the reader works in a folder that also holds sign-in data, and the job adds Docker mounts) and an independent Auditor.

## Risks

- Antigravity's file format isn't documented and may change. Unknown steps and fields are ignored, and a conversation the reader can't make sense of is simply not shown.
- Copying a conversation file costs a little disk work. Files are 0.5-3 MB and are only copied when they change.
- Matching a coworker by folder and time can be wrong if someone starts their own Antigravity session in the same folder while another session is running a command there. The command-text match is checked first to make that rare.
- A run that only matches by a folder written late in a very long command won't be nested.
- Leaving Antigravity out of World means World visitors don't see those characters for now.
- On Node 22.12 the reader is off (one log line says why). CI and Docker use newer versions.

## Out of scope

- Nesting Antigravity runs started from Codex or Copilot sessions: those sessions don't track their shell commands yet.
- Linking Copilot or Codex runs to their parent session. The same matching could be reused later.
- The live terminal view, conversation playback and deliveries for Antigravity: they need a reader for its binary format instead of text lines.
- An Antigravity usage or quota bar: the files have no quota data.
- Sending messages to, approving prompts for, or resuming Antigravity sessions from the office.
- Changing the World protocol.

All four out-of-scope items that could be built later go on the roadmap.
