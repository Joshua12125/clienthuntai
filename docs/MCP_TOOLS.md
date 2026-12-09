# MCP tools

_Generated from the source by `scripts/gen-tool-docs.ts`. Do not edit by hand._

ClientHunt defines 16 product tools plus 2 proposed additions pending approval (`get_account_usage`, `delete_prospect`). Discovery tools are listed only when their data provider is configured.
Inputs are snake_case and validated strictly (unknown fields are rejected). Outputs are returned as `structuredContent` (camelCase) and as JSON text.

Errors come back as tool results with `isError: true` and a JSON body `{ "error": { "code", "message", "details?" } }`.
Codes: `UNAUTHENTICATED`, `FEATURE_NOT_IN_PLAN`, `USAGE_LIMIT_REACHED`, `STORAGE_LIMIT_REACHED`, `RATE_LIMITED`, `VALIDATION_ERROR`, `NOT_FOUND`, `PROVIDER_NOT_CONFIGURED`, `PROVIDER_ERROR`, `ROBOTS_DISALLOWED`, `FETCH_BLOCKED`, `FETCH_FAILED`, `INTERNAL_ERROR`.

| Tool | Plan feature | Usage counted | readOnly | destructive | openWorld |
|---|---|---|---|---|---|
| `create_opportunity_search` | async_opportunity_search | 1 `searches` | false | false | true |
| `search_businesses` | business_discovery | 1 `searches` | false | false | true |
| `search_freelance_jobs` | job_discovery | 1 `searches` | false | false | true |
| `get_search_status` | (any signed-in user) | none | true | false | false |
| `get_search_results` | (any signed-in user) | none | true | false | false |
| `research_business` | website_research | 1 `research_runs` | false | false | true |
| `analyze_business_pain_points` | pain_point_analysis | 1 `research_runs` | false | false | true |
| `find_business_contacts` | contact_discovery | 1 `contact_lookups` | false | false | true |
| `verify_business_contacts` | contact_verification | 1 `contact_verifications` per email | false | false | true |
| `score_opportunity` | opportunity_scoring | none | false | false | false |
| `generate_outreach` | outreach_generation | 1 `outreach_drafts` | false | false | false |
| `save_outreach_draft` | outreach_generation | none | false | false | false |
| `record_outreach_event` | outreach_tracking | none | false | false | false |
| `save_prospect` | prospect_management | none | false | false | false |
| `list_saved_prospects` | prospect_management | none | true | false | false |
| `export_prospects` | csv_export | 1 `exports` | false | false | false |
| `get_account_usage` | (any signed-in user) | none | true | false | false |
| `delete_prospect` | prospect_management | none | false | true | false |

## create_opportunity_search

**Start a background opportunity search.** Starts a larger search for businesses or public freelance jobs that runs in the background, for when the user wants many results at once. Returns a search_id immediately; check progress with get_search_status and read results with get_search_results. Side effects: creates a saved search. Counts toward the user's monthly search allowance; calls that fail are not counted. Limitations: results come only from the configured search provider and include their source URLs; if no provider is configured the tool returns PROVIDER_NOT_CONFIGURED.

| Input | Type | Required | Notes |
|---|---|---|---|
| `kind` | `businesses` \| `jobs` | yes |  |
| `business_query` | object { services, industry, location, keywords, limit } | no |  |
| `job_query` | object { skills, keywords, remote_only, posted_within_days, limit } | no |  |

Output fields: `searchId`, `kind`, `status`, `createdAt`, `updatedAt`, `resultCount`, `error`

## search_businesses

**Search for businesses.** Finds businesses that may need the user's freelance services, filtered by service type, industry, location and keywords. Use it when the user asks to find potential clients. Returns business names, websites, locations, public phone numbers and the source URL of each result, plus the data-source attribution to show with them. Side effects: saves the search so results can be reopened or saved as prospects. Counts toward the user's monthly search allowance; calls that fail are not counted. Limitations: results come only from the configured search provider; the number of results per search is capped by the user's account.

| Input | Type | Required | Notes |
|---|---|---|---|
| `services` | `web_design` \| `web_development` \| `ecommerce` \| `seo` \| `social_media` \| `digital_marketing` \| `paid_ads` \| `automation` \| `graphic_design` \| `analytics` \| `email_marketing` \| `other`[] | yes | Services the freelancer offers; used to find businesses that may need them |
| `industry` | string | no | Target industry, e.g. "dental clinics" |
| `location` | string | no | City, region or country |
| `keywords` | string[] | no |  |
| `limit` | integer | no | default 10; range 1..50 |

Output fields: `searchId`, `results`, `capped`, `attribution`

## search_freelance_jobs

**Search public freelance jobs.** Finds recently posted remote and freelance jobs on public job boards that match the given skills. Use it when the user wants open roles or projects to apply to rather than businesses to approach. Returns job titles, companies, locations, pay when published, and a link to each job on its board, plus the board attribution to show. Side effects: saves the search. Counts toward the user's monthly search allowance; calls that fail are not counted. Limitations: covers only boards that permit this use; listings can be delayed or already closed, so the user applies on the board itself.

| Input | Type | Required | Notes |
|---|---|---|---|
| `skills` | string[] | yes | Skills to match, e.g. ["shopify", "seo"] |
| `keywords` | string[] | no |  |
| `remote_only` | boolean | no | default true |
| `posted_within_days` | integer | no | default 14; range 1..60 |
| `limit` | integer | no | default 10; range 1..50 |

Output fields: `searchId`, `results`, `capped`, `attribution`

## get_search_status

**Check search status.** Returns the status (queued, running, completed or failed) and result count of a search started with create_opportunity_search. Read-only.

| Input | Type | Required | Notes |
|---|---|---|---|
| `search_id` | string | yes |  |

Output fields: `searchId`, `kind`, `status`, `createdAt`, `updatedAt`, `resultCount`, `error`

## get_search_results

**Get search results.** Returns the stored results of one of the user's searches, in pages, each with its source URL. Read-only.

| Input | Type | Required | Notes |
|---|---|---|---|
| `search_id` | string | yes |  |
| `offset` | integer | no | default 0; range 0..9007199254740991 |
| `limit` | integer | no | default 20; range 1..50 |

Output fields: `searchId`, `status`, `kind`, `total`, `offset`, `businesses`, `jobs`, `attribution`, `unavailable`

## research_business

**Research a business website.** Reads a business's public website and reports observable facts: page title and description, website platform, analytics or ad tracking detected, and linked social profiles, each with the page it came from. Use it to learn about a business before contacting it. depth "deep" also reads linked contact pages. Side effects: when prospect_id is given, saves the findings to that prospect. Counts toward the user's monthly research allowance; calls that fail are not counted. Limitations: respects robots.txt and skips pages the site disallows; reads at most a few pages; does not log in or read private content.

| Input | Type | Required | Notes |
|---|---|---|---|
| `url` | string | no | The business's own website URL |
| `prospect_id` | string | no | A saved prospect; results are attached to it |
| `depth` | `basic` \| `deep` | no | default "basic" |

Output fields: `prospectId`, `pages`, `findings`, `skippedPages`

## analyze_business_pain_points

**Find website improvement opportunities.** Checks a business's homepage for concrete, observable issues such as no HTTPS, no mobile viewport, missing meta description or headings, missing analytics, images without alt text and an outdated copyright year. Each finding states exactly what was observed and links to the page. Use it to find specific, evidence-backed reasons to contact a business. Side effects: when prospect_id is given, saves the findings to that prospect. Counts toward the user's monthly research allowance; calls that fail are not counted. Limitations: checks one page at one moment; findings are observations, not a full audit.

| Input | Type | Required | Notes |
|---|---|---|---|
| `url` | string | no | The business's own website URL |
| `prospect_id` | string | no | A saved prospect; results are attached to it |

Output fields: `prospectId`, `analyzedUrl`, `findings`

## find_business_contacts

**Find public business contacts.** Finds contact routes a business publishes on its own website: role-based email addresses (such as info@ or sales@), phone numbers, contact forms and social profiles, each with the page it was found on. Use it when the user wants to reach a business. Side effects: when prospect_id is given, saves the contacts to that prospect. Counts toward the user's monthly contact lookup allowance; calls that fail are not counted. Limitations: only reads the business's own public pages and respects robots.txt; personal-looking email addresses of individual people are left out and only counted.

| Input | Type | Required | Notes |
|---|---|---|---|
| `url` | string | no | The business's own website URL |
| `prospect_id` | string | no | A saved prospect; results are attached to it |

Output fields: `prospectId`, `contacts`, `personalEmailsOmitted`, `pagesChecked`, `skippedPages`

## verify_business_contacts

**Check business email addresses.** Checks whether email addresses are correctly formatted and whether their domain has mail servers (an MX lookup). "mail_server_found" means the domain can receive email; it does not confirm that the specific mailbox exists. Side effects: when prospect_id is given, saves the results on that prospect's contacts. Counts toward the user's monthly verification allowance, one per address.

| Input | Type | Required | Notes |
|---|---|---|---|
| `emails` | string[] | no |  |
| `prospect_id` | string | no | Verify all emails saved on this prospect |

Output fields: `prospectId`, `results`

## score_opportunity

**Score a saved prospect.** Scores a saved prospect from 0 to 100 using only evidence already stored on it: documented opportunities, fit with the user's services, public contact routes and research coverage. Every point is explained and linked to its source. Use it to rank prospects. Side effects: saves the score on the prospect. Does not fetch anything new.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_id` | string | yes |  |
| `freelancer_services` | `web_design` \| `web_development` \| `ecommerce` \| `seo` \| `social_media` \| `digital_marketing` \| `paid_ads` \| `automation` \| `graphic_design` \| `analytics` \| `email_marketing` \| `other`[] | yes |  |

Output fields: `prospectId`, `score`, `grade`, `insufficientEvidence`, `breakdown`, `missingEvidence`

## generate_outreach

**Prepare an outreach brief.** Builds a brief for a personalised outreach message to a saved prospect: the sourced facts that can be mentioned, a suggested public contact route and writing guidelines. Use it when the user asks to draft a message to a prospect, then write the draft from the brief and show it to the user. Counts toward the user's monthly outreach draft allowance; calls that fail are not counted. Nothing is sent: ClientHunt has no ability to send messages.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_id` | string | yes |  |
| `channel` | `email` \| `linkedin` \| `contact_form` \| `other` | no | default "email" |
| `tone` | `friendly` \| `professional` \| `concise` \| `consultative` | no | default "professional" |
| `max_words` | integer | no | default 140; range 40..300 |
| `freelancer` | object { name, services, portfolio_url, offer } | yes |  |

Output fields: `mode`, `prospect`, `suggestedRecipient`, `groundedFacts`, `freelancer`, `channel`, `tone`, `maxWords`, `insufficientEvidence`, `writingRules`, `draft`

## save_outreach_draft

**Save an outreach draft.** Saves a message draft for a prospect with the status 'pending user review', linked to the findings it relies on. Use it after the user has seen the draft and wants to keep it. Side effects: creates a draft record. Nothing is sent.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_id` | string | yes |  |
| `channel` | `email` \| `linkedin` \| `contact_form` \| `other` | yes |  |
| `subject` | string | no |  |
| `body` | string | yes |  |
| `grounded_finding_ids` | string[] | no | default [] |

Output fields: `draftId`, `prospectId`, `status`, `createdAt`

## record_outreach_event

**Log outreach activity.** Records something that happened with a prospect, such as the user sending a message themselves, a reply, a bounce, a meeting booked or a note, and updates the prospect's stage. Side effects: adds an activity record and may change the prospect status.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_id` | string | yes |  |
| `event_type` | `sent_manually` \| `replied` \| `bounced` \| `meeting_booked` \| `not_interested` \| `follow_up_scheduled` \| `note` | yes |  |
| `draft_id` | string | no |  |
| `occurred_at` | string | no |  |
| `note` | string | no |  |

Output fields: `eventId`, `prospectId`, `eventType`, `occurredAt`, `prospectStatus`

## save_prospect

**Save a prospect.** Adds a business to the user's prospect list, from a search result or from details the user gives. If the same website (or name and location) is already saved, returns the existing prospect instead of creating a duplicate. Side effects: creates a prospect record. The number of saved prospects is limited per account.

| Input | Type | Required | Notes |
|---|---|---|---|
| `business_name` | string | no |  |
| `website` | string | no | URL or bare domain |
| `location` | string | no |  |
| `industry` | string | no |  |
| `tags` | string[] | no |  |
| `notes` | string | no |  |
| `from_search` | object { search_id, result_id } | no |  |

Output fields: `duplicate`, `prospect`

## list_saved_prospects

**List saved prospects.** Lists the user's saved prospects with optional filters for stage, tag and minimum score. Set include_details to also return each prospect's findings and contacts with sources. Read-only.

| Input | Type | Required | Notes |
|---|---|---|---|
| `status` | `new` \| `researching` \| `qualified` \| `contacted` \| `replied` \| `won` \| `lost` \| `archived` | no |  |
| `tag` | string | no |  |
| `min_score` | integer | no | range 0..100 |
| `include_details` | boolean | no | default false |
| `offset` | integer | no | default 0; range 0..9007199254740991 |
| `limit` | integer | no | default 25; range 1..100 |

Output fields: `total`, `offset`, `prospects`

## export_prospects

**Export prospects to CSV.** Returns saved prospects as CSV text with their findings, contacts and source URLs, for use in a spreadsheet or CRM. Use it when the user asks to export or download their list. Counts toward the user's monthly export allowance; calls that fail are not counted. The number of rows per export is limited per account.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_ids` | string[] | no |  |
| `status` | `new` \| `researching` \| `qualified` \| `contacted` \| `replied` \| `won` \| `lost` \| `archived` | no |  |
| `tag` | string | no |  |
| `min_score` | integer | no | range 0..100 |
| `include_contacts` | boolean | no | default true |

Output fields: `filename`, `mimeType`, `rowCount`, `totalMatching`, `truncated`, `csv`

## get_account_usage

**Show account usage.** Shows the user's ClientHunt plan, the current monthly period, and how much of each monthly allowance is used and left. Read-only.

No inputs.

Output fields: `plan`, `planName`, `subscriptionStatus`, `downgradedFromLapsedPlan`, `periodStart`, `periodEnd`, `usage`, `savedProspects`, `features`

## delete_prospect

**Delete a saved prospect.** Permanently deletes one of the user's saved prospects together with its findings, contacts, drafts and activity. Use it only when the user explicitly asks to remove a prospect. This cannot be undone.

| Input | Type | Required | Notes |
|---|---|---|---|
| `prospect_id` | string | yes |  |

Output fields: `prospectId`, `businessName`, `deletedDrafts`, `deletedEvents`
