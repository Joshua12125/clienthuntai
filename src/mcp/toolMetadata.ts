/**
 * Public-facing tool metadata, kept in one place so it can be reviewed against
 * both directories' rules:
 *  - Claude: every tool has a title plus readOnlyHint/destructiveHint; names <= 64 chars;
 *    descriptions say what the tool does and when to use it, without steering the model.
 *  - ChatGPT: readOnlyHint, destructiveHint and openWorldHint set explicitly on every tool;
 *    descriptions cover purpose, when to use, limitations and side effects, and never
 *    advertise pricing, plans, credits or upgrades.
 * Annotation rules applied (OpenAI definitions, which are the stricter of the two):
 *  - readOnlyHint true ONLY if the call changes nothing: no saved records, no queued jobs
 *    and no consumption of the user's monthly allowance.
 *  - destructiveHint true if the call deletes or irreversibly overwrites data.
 *  - openWorldHint true if the call reaches the public internet or arbitrary third parties.
 */

export interface ToolAnnotationSet {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
  idempotentHint: boolean;
}

export interface ToolMetadata {
  title: string;
  description: string;
  annotations: ToolAnnotationSet;
  /** Short status labels ChatGPT shows while the tool runs (max ~64 chars). */
  invoking: string;
  invoked: string;
}

const READ: ToolAnnotationSet = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true };
const WRITE_PRIVATE: ToolAnnotationSet = { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false };
const WRITE_WEB: ToolAnnotationSet = { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: false };

const ALLOWANCE = (what: string) => `Counts toward the user's monthly ${what} allowance; calls that fail are not counted.`;

export const TOOL_METADATA: Record<string, ToolMetadata> = {
  create_opportunity_search: {
    title: 'Start a background opportunity search',
    description:
      'Starts a larger search for businesses or public freelance jobs that runs in the background, for when the user wants many results at once. ' +
      'Returns a search_id immediately; check progress with get_search_status and read results with get_search_results. ' +
      'Side effects: creates a saved search. ' + ALLOWANCE('search') +
      ' Limitations: results come only from the configured search provider and include their source URLs; if no provider is configured the tool returns PROVIDER_NOT_CONFIGURED.',
    annotations: WRITE_WEB,
    invoking: 'Starting search…',
    invoked: 'Search started',
  },
  search_businesses: {
    title: 'Search for businesses',
    description:
      "Finds businesses that may need the user's freelance services, filtered by service type, industry, location and keywords. Use it when the user asks to find potential clients. " +
      'Returns business names, websites, locations, public phone numbers and the source URL of each result, plus the data-source attribution to show with them. Side effects: saves the search so results can be reopened or saved as prospects. ' +
      ALLOWANCE('search') + ' Limitations: results come only from the configured search provider; the number of results per search is capped by the user\'s account.',
    annotations: WRITE_WEB,
    invoking: 'Searching businesses…',
    invoked: 'Businesses found',
  },
  search_freelance_jobs: {
    title: 'Search public freelance jobs',
    description:
      'Finds recently posted remote and freelance jobs on public job boards that match the given skills. Use it when the user wants open roles or projects to apply to rather than businesses to approach. ' +
      'Returns job titles, companies, locations, pay when published, and a link to each job on its board, plus the board attribution to show. Side effects: saves the search. ' + ALLOWANCE('search') +
      ' Limitations: covers only boards that permit this use; listings can be delayed or already closed, so the user applies on the board itself.',
    annotations: WRITE_WEB,
    invoking: 'Searching jobs…',
    invoked: 'Jobs found',
  },
  get_search_status: {
    title: 'Check search status',
    description: 'Returns the status (queued, running, completed or failed) and result count of a search started with create_opportunity_search. Read-only.',
    annotations: READ,
    invoking: 'Checking search…',
    invoked: 'Search status ready',
  },
  get_search_results: {
    title: 'Get search results',
    description: 'Returns the stored results of one of the user\'s searches, in pages, each with its source URL. Read-only.',
    annotations: READ,
    invoking: 'Loading results…',
    invoked: 'Results loaded',
  },
  research_business: {
    title: 'Research a business website',
    description:
      "Reads a business's public website and reports observable facts: page title and description, website platform, analytics or ad tracking detected, and linked social profiles, each with the page it came from. " +
      'Use it to learn about a business before contacting it. depth "deep" also reads linked contact pages. ' +
      'Side effects: when prospect_id is given, saves the findings to that prospect. ' + ALLOWANCE('research') +
      ' Limitations: respects robots.txt and skips pages the site disallows; reads at most a few pages; does not log in or read private content.',
    annotations: WRITE_WEB,
    invoking: 'Reading website…',
    invoked: 'Website reviewed',
  },
  analyze_business_pain_points: {
    title: 'Find website improvement opportunities',
    description:
      "Checks a business's homepage for concrete, observable issues such as no HTTPS, no mobile viewport, missing meta description or headings, missing analytics, images without alt text and an outdated copyright year. " +
      'Each finding states exactly what was observed and links to the page. Use it to find specific, evidence-backed reasons to contact a business. ' +
      'Side effects: when prospect_id is given, saves the findings to that prospect. ' + ALLOWANCE('research') +
      ' Limitations: checks one page at one moment; findings are observations, not a full audit.',
    annotations: WRITE_WEB,
    invoking: 'Checking homepage…',
    invoked: 'Opportunities found',
  },
  find_business_contacts: {
    title: 'Find public business contacts',
    description:
      "Finds contact routes a business publishes on its own website: role-based email addresses (such as info@ or sales@), phone numbers, contact forms and social profiles, each with the page it was found on. " +
      'Use it when the user wants to reach a business. Side effects: when prospect_id is given, saves the contacts to that prospect. ' + ALLOWANCE('contact lookup') +
      " Limitations: only reads the business's own public pages and respects robots.txt; personal-looking email addresses of individual people are left out and only counted.",
    annotations: WRITE_WEB,
    invoking: 'Finding contacts…',
    invoked: 'Contacts found',
  },
  verify_business_contacts: {
    title: 'Check business email addresses',
    description:
      'Checks whether email addresses are correctly formatted and whether their domain has mail servers (an MX lookup). ' +
      '"mail_server_found" means the domain can receive email; it does not confirm that the specific mailbox exists. ' +
      'Side effects: when prospect_id is given, saves the results on that prospect\'s contacts. Counts toward the user\'s monthly verification allowance, one per address.',
    annotations: WRITE_WEB,
    invoking: 'Checking emails…',
    invoked: 'Emails checked',
  },
  score_opportunity: {
    title: 'Score a saved prospect',
    description:
      "Scores a saved prospect from 0 to 100 using only evidence already stored on it: documented opportunities, fit with the user's services, public contact routes and research coverage. " +
      'Every point is explained and linked to its source. Use it to rank prospects. Side effects: saves the score on the prospect. Does not fetch anything new.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    invoking: 'Scoring prospect…',
    invoked: 'Prospect scored',
  },
  generate_outreach: {
    title: 'Prepare an outreach brief',
    description:
      'Builds a brief for a personalised outreach message to a saved prospect: the sourced facts that can be mentioned, a suggested public contact route and writing guidelines. ' +
      'Use it when the user asks to draft a message to a prospect, then write the draft from the brief and show it to the user. ' +
      ALLOWANCE('outreach draft') + ' Nothing is sent: ClientHunt has no ability to send messages.',
    annotations: WRITE_PRIVATE,
    invoking: 'Preparing brief…',
    invoked: 'Brief ready',
  },
  save_outreach_draft: {
    title: 'Save an outreach draft',
    description:
      "Saves a message draft for a prospect with the status 'pending user review', linked to the findings it relies on. Use it after the user has seen the draft and wants to keep it. " +
      'Side effects: creates a draft record. Nothing is sent.',
    annotations: WRITE_PRIVATE,
    invoking: 'Saving draft…',
    invoked: 'Draft saved',
  },
  record_outreach_event: {
    title: 'Log outreach activity',
    description:
      'Records something that happened with a prospect, such as the user sending a message themselves, a reply, a bounce, a meeting booked or a note, and updates the prospect\'s stage. ' +
      'Side effects: adds an activity record and may change the prospect status.',
    annotations: WRITE_PRIVATE,
    invoking: 'Logging activity…',
    invoked: 'Activity logged',
  },
  save_prospect: {
    title: 'Save a prospect',
    description:
      "Adds a business to the user's prospect list, from a search result or from details the user gives. If the same website (or name and location) is already saved, returns the existing prospect instead of creating a duplicate. " +
      'Side effects: creates a prospect record. The number of saved prospects is limited per account.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    invoking: 'Saving prospect…',
    invoked: 'Prospect saved',
  },
  list_saved_prospects: {
    title: 'List saved prospects',
    description:
      "Lists the user's saved prospects with optional filters for stage, tag and minimum score. Set include_details to also return each prospect's findings and contacts with sources. Read-only.",
    annotations: READ,
    invoking: 'Loading prospects…',
    invoked: 'Prospects loaded',
  },
  export_prospects: {
    title: 'Export prospects to CSV',
    description:
      'Returns saved prospects as CSV text with their findings, contacts and source URLs, for use in a spreadsheet or CRM. Use it when the user asks to export or download their list. ' +
      ALLOWANCE('export') + ' The number of rows per export is limited per account.',
    annotations: WRITE_PRIVATE,
    invoking: 'Preparing export…',
    invoked: 'Export ready',
  },
  get_account_usage: {
    title: 'Show account usage',
    description: "Shows the user's ClientHunt plan, the current monthly period, and how much of each monthly allowance is used and left. Read-only.",
    annotations: READ,
    invoking: 'Checking usage…',
    invoked: 'Usage ready',
  },
  delete_prospect: {
    title: 'Delete a saved prospect',
    description:
      'Permanently deletes one of the user\'s saved prospects together with its findings, contacts, drafts and activity. Use it only when the user explicitly asks to remove a prospect. This cannot be undone.',
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: true },
    invoking: 'Deleting prospect…',
    invoked: 'Prospect deleted',
  },
};
