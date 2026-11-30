# Privacy and network

- **Claude Code goes online; Clade does not.** Every message you send goes to
  Anthropic through Claude Code, the same as using `claude` in Terminal.
  Clade's own code makes no internet connections and has no analytics.
- **One local server.** Clade listens on `127.0.0.1` only, on a random port
  with a new token at each launch, so that Claude Code's permission hook can
  show its questions as cards. The port and token are kept in a file in
  Clade's data folder that only your user can read.
- **Account row.** Clade runs `claude auth status` with network access blocked
  (`sandbox-exec`) and keeps only your email and plan. The Settings switch
  "Show account name" hides the email.
- **Usage bars.** When you open the account menu, Clade types `/usage` into
  Claude Code's hidden terminal and reads the numbers off the screen. Claude
  Code fetches those numbers from Anthropic.
- **One link.** "Source on GitHub" in the account menu opens this repository
  in your browser when you click it.
- **Side panel pages** run in their own sandbox with every network request
  blocked. They cannot reach the app or Claude Code.
- **Claude Code's Artifact tool** (pages published on claude.ai) is turned off
  for the sessions Clade starts (`--disallowedTools=Artifact`). Your own Claude
  Code settings are not changed.

Check on this branch: with Clade open on a folder and no message sent, `lsof`
showed only listening sockets on `127.0.0.1` for Clade's processes.
