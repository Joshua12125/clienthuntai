# ClientHunt AI directory submission package

Target listings: the **Claude Connectors Directory** and the **ChatGPT Directory** (OpenAI plugins), both backed by the same ClientHunt MCP server. Neither listing is submitted or published yet. Do not describe ClientHunt as "available in" or "listed on" either directory until each platform approves and publishes it.

## Contents

| Path | What it is |
|---|---|
| `CLAUDE_CHECKLIST.md` | Claude requirements, status of each, sources |
| `CHATGPT_CHECKLIST.md` | ChatGPT/OpenAI requirements, status of each, sources |
| `claude/listing.json` | Answers for each step of the Claude developer portal (length-checked) |
| `openai/plugin.json`, `openai/mcp.json` | ChatGPT plugin manifest, test cases and OAuth settings |
| `assets/` | Placeholder icon (SVG source + 512 px and 128 px PNG) |
| `demo-site/` | Fictional "Riverside Bakery" site for reviewers, hosted on your domain |
| `TEST_PLAN.md` | 5 positive + 3 negative review cases, pre-submission test steps |
| `REVIEWER_ACCOUNT.md` | How to set up the reviewer account (credentials go only into the portals) |
| `DEMO_VIDEO_SCRIPT.md` | Walkthrough video script for ChatGPT review |
| `../legal/` | Privacy policy, terms of service and support page (drafts for legal review) |
| `../docs/USER_GUIDE.md` | Public documentation |

## Commands

```bash
npm run submission:check            # validate limits; list publication blockers
npm run submission:check -- --strict  # fail while any blocker remains
npm run submission:package -- --draft # build a ZIP to try the OpenAI portal's validator
npm run submission:package          # build the final ZIP (refuses while blockers remain)
```

## Order of work to publication

1. Decide the domain, the authorization server and the legal entity (decisions D1–D4 in the project report).
2. Phase 3: Postgres storage, authorization server + sign-in/consent page, deploy on HTTPS, host legal docs and the demo site.
3. Implement the policy commitments (retention jobs, suppression list, account deletion).
4. Fill placeholders, get legal review, final icon; run `submission:check --strict`.
5. Test every tool in MCP Inspector, Claude (custom connector) and ChatGPT developer mode.
6. Submit to Claude (portal) and ChatGPT (ZIP). Track reviews; publish ChatGPT after approval.
7. Integrate a licensed business-search provider; the discovery tools appear automatically once configured and go through each directory's update review.
