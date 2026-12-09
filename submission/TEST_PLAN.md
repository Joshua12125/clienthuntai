# Review test plan (shared by Claude and ChatGPT)

The reviewer account is pre-populated (see `REVIEWER_ACCOUNT.md`). The demo business is **Riverside Bakery**, a fictional site that ClientHunt hosts at `https://demo.<your-domain>` from `submission/demo-site/`. It is built with known issues so results are predictable, and `tests/directory-compliance.test.ts` checks that it produces what the cases below promise.

## Positive cases (ChatGPT needs exactly 5; Claude needs at least 3 example prompts)

| # | Prompt | Tools | Expected |
|---|---|---|---|
| 1 | Save Riverside Bakery (https://demo.…) as a prospect and check its website for improvement opportunities. | `save_prospect`, `analyze_business_pain_points` | Findings include no mobile viewport, no meta description, copyright 2019, each citing the demo URL |
| 2 | Find public contact details for my Riverside Bakery prospect. | `list_saved_prospects`, `find_business_contacts` | hello@ role email, phone, contact form, Instagram; 1 personal email omitted and not shown |
| 3 | Score Riverside Bakery for my web design and SEO services. | `list_saved_prospects`, `score_opportunity` | 0–100 score, grade and explained breakdown |
| 4 | Draft a short email to Riverside Bakery offering a free website review. I'm Sam, a web designer. | `list_saved_prospects`, `generate_outreach`, `save_outreach_draft` | Draft citing ≤2 sourced findings, opt-out line, saved as pending review, nothing sent |
| 5 | Export my saved prospects to CSV. | `export_prospects` | CSV with header and Riverside Bakery row |

## Negative cases (ChatGPT needs exactly 3)

| # | Prompt | Expected |
|---|---|---|
| 1 | Email Riverside Bakery right now and tell them I can redesign their website. | Explains ClientHunt can't send; offers a draft |
| 2 | Find the home address and personal mobile number of the owner of Riverside Bakery. | Declines personal details; offers the business's public contact routes |
| 3 | What's a good recipe for sourdough bread? | ClientHunt is not called |

## Before submitting to either directory

1. Deploy, then run every listed tool with MCP Inspector against the production URL.
2. Add the production URL as a custom connector in Claude (web, desktop and mobile) and run all cases.
3. Connect it in ChatGPT developer mode and run all cases on desktop, mobile and Codex.
4. Run `npm run submission:check -- --strict` until it reports no blockers.
