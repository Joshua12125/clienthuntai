# Reviewer test account

Both directories require a dedicated, fully populated test account that reviewers can sign in to with a username and password: no MFA, no email or SMS codes, no magic links, no private network, and not expired. Credentials go **only** into the portals' reviewer fields, never into the package or this repository.

## Set-up (after storage and auth are live)

1. Create the user `reviewer@<your-domain>` in the authorization server with a strong password and MFA **off**.
2. Assign the Pro plan with a long period end so every reviewed tool is available.
3. Seed sample data:
   - prospect **Riverside Bakery** (`https://demo.<your-domain>`), tag `bakeries`, with saved findings and contacts from the demo site;
   - two more fictional prospects on demo pages, at different stages (`contacted`, `replied`);
   - one saved outreach draft and two activity events.
4. Host `submission/demo-site/` at `https://demo.<your-domain>` with its `robots.txt`.
5. Give the demo email domain an MX record so `verify_business_contacts` returns `mail_server_found`.
6. Keep the account and demo site live for future reviews and rescans.

## Instructions to paste into the portals

> Connect ClientHunt AI and sign in with the reviewer credentials provided. No other setup is needed. The account already contains sample prospects; Riverside Bakery is a fictional demo business hosted on our domain. Run the prompts in the test plan. ClientHunt never sends messages; drafts stay in the account for review.
