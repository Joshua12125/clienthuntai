# ClientHunt AI User Guide

ClientHunt AI helps freelancers (web designers, developers, Shopify and eCommerce specialists, SEO, social media and digital marketers, automation specialists, designers) find and qualify potential clients without leaving their AI assistant.

Everything ClientHunt reports comes with the web page it came from, and ClientHunt never sends messages. You review drafts and send them yourself.

## Connect

**Claude:** open Settings → Connectors (or the connectors directory), search **ClientHunt AI**, select **Connect** and sign in to your ClientHunt account.

**ChatGPT:** open the apps directory from the tools menu, search **ClientHunt AI**, select **Connect** and sign in.

You need a ClientHunt account. Signing in lets ClientHunt keep your prospects private to you.

## What you can ask

| You want to… | Try asking | Tools used |
|---|---|---|
| Find businesses to approach | "Find dental clinics in Lagos that might need a new website" | `search_businesses` |
| Find open freelance jobs | "Find recent remote Shopify jobs" | `search_freelance_jobs` |
| Run a bigger search in the background | "Start a search for 50 bakeries in Manchester needing SEO" | `create_opportunity_search`, `get_search_status`, `get_search_results` |
| Save a business | "Save joesplumbing.com as a prospect, tag it plumbers" | `save_prospect` |
| Learn about a business | "Research joesplumbing.com" | `research_business` |
| Find specific opportunities | "What could be improved on this prospect's website?" | `analyze_business_pain_points` |
| Find how to contact them | "Find public contact details for this prospect" | `find_business_contacts` |
| Check an email domain | "Check whether info@joesplumbing.com can receive email" | `verify_business_contacts` |
| Rank prospects | "Score this prospect for my web design and SEO services" | `score_opportunity` |
| Write a message | "Draft a short email to this prospect" | `generate_outreach`, `save_outreach_draft` |
| Track progress | "I sent the email to Joe's Plumbing today" | `record_outreach_event` |
| Review your list | "Show my qualified prospects" | `list_saved_prospects` |
| Export | "Export my prospects to CSV" | `export_prospects` |
| Remove a prospect | "Delete the Joe's Plumbing prospect" | `delete_prospect` |
| Check your allowances | "How much ClientHunt usage do I have left?" | `get_account_usage` |

## How research works

- ClientHunt reads a few pages of the business's own public website and follows its robots.txt rules.
- Opportunities are concrete observations, such as "No `<meta name=viewport>` tag", each with the page it was seen on.
- Contacts are routes the business publishes: role-based emails (info@, sales@), phone numbers, contact forms and social profiles. Email addresses that look like an individual person's are left out.
- Email checks confirm the domain accepts mail; they do not prove a mailbox exists.
- Scores use only the evidence saved on a prospect, and every point is explained.

## Outreach responsibly

ClientHunt prepares a brief from sourced facts and your assistant writes a draft for you to review. Send messages yourself, one at a time, to relevant businesses. Follow anti-spam laws, include a way to opt out and respect replies asking you to stop.

## Plans and allowances

Each account has monthly allowances for searches, research, contact lookups, email checks, outreach briefs and exports, plus a limit on saved prospects. Calls that fail are not counted. Plan details are at [PLANS INFO URL].

## Troubleshooting

| Message | Meaning |
|---|---|
| `PROVIDER_NOT_CONFIGURED` | That capability is not available yet. Nothing was counted. |
| `USAGE_LIMIT_REACHED` | This month's allowance for that action is used up. |
| `FEATURE_NOT_IN_PLAN` | Your current plan does not include that feature. |
| `ROBOTS_DISALLOWED` | The site asks automated tools not to read that page. |
| `FETCH_FAILED` | The website could not be reached or returned an error. |
| `STORAGE_LIMIT_REACHED` | Your saved-prospect limit is reached; delete prospects you no longer need. |

More help: [Support](/support) · [Privacy Policy](/privacy) · [Terms of Service](/terms)
