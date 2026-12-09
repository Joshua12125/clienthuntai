# Data providers

ClientHunt shows provider data to its own users inside Claude and ChatGPT. Both directories reject apps that pass on third-party data without permission: Claude requires first-party APIs or "APIs you legitimately proxy", and OpenAI forbids integrating third-party APIs "without authorization and compliance with their terms". So a provider is only wired in when its terms allow use inside another company's product.

Terms checked 9 Dec 2026. Re-check before launch.

| Provider | Status | Why |
|---|---|---|
| **Foursquare Places** | ✅ Built (`foursquare`) | Self-service licence allows integrating Places Data into your own service and displaying it, with attribution. Pay-as-you-go allows caching only the place ID, so ClientHunt stores IDs and re-reads details when a saved search is opened |
| **OpenStreetMap** (Nominatim + Overpass) | ✅ Built (`openstreetmap`) | Open data (ODbL): storage and display allowed with "© OpenStreetMap contributors". The public servers are donated and rate limited (Nominatim 1 request/second), so use a paid OSM host or your own instance at volume |
| ClientHunt's own crawler | ✅ Built | Reads a few public pages of the business's own site and honours robots.txt |
| **Exa** | ⏸ Needs written permission | Licence is "for the limited purposes set forth in the documentation"; bars copying information except browser display caching, distributing information obtained through the service, and reselling without consent |
| **Firecrawl** | ⏸ Needs written permission; probably not needed | Terms bar commercial use "except as expressly authorized by Firecrawl". ClientHunt's own crawler already covers website research. Firecrawl would only help with JavaScript-heavy sites |
| **Apollo.io** | ❌ Not recommended | API licence is "solely for your internal business purposes", and integrating it with your product needs Apollo's approval. It is also mostly personal contact data on individual employees; Apollo is a registered data broker. That conflicts with ClientHunt's privacy approach (personal emails left out) and makes directory privacy review harder |
| Google Places | ❌ Not used | Only place IDs may be stored; names, addresses and other details can't be kept, which doesn't fit saving prospects |

## Freelance and remote job boards

| Board | Status | Terms that apply |
|---|---|---|
| **Himalayas** | ✅ Built (`himalayas`) | Jobs may be shown "on your own job board, site or app without asking". Show a visible credit with a link back; Apply must use the job's `applicationLink`; don't pass jobs on to other job boards or aggregators. Searched per query, cached for an hour |
| **Remote OK** | ✅ Built (`remoteok`) | Link back to the job's Remote OK page (a normal, followed link) and name Remote OK as the source; don't use its logo. One feed, fetched at most hourly and filtered by ClientHunt |
| **Jobicy** | ✅ Built (`jobicy`) | May be used in your own products without asking; keep Jobicy as the source and its job URL; poll no more than once an hour (cached for an hour) |
| Remotive | ❌ Not used | Its terms say showing its jobs to collect sign-ups or email addresses is a violation, and ClientHunt requires an account |
| We Work Remotely | ❌ Not used | Its terms forbid saving or storing its data, and ClientHunt saves searches |
| Upwork, Freelancer.com | ❌ Not used | No public licence found for showing their projects inside another product; would need a partner agreement |

Every job links to its listing on the board, and results include the boards' credits (`attribution`). Users apply on the board itself.

## Configuration

```
BUSINESS_SEARCH_PROVIDERS=foursquare,openstreetmap   # tried in this order
FOURSQUARE_API_KEY=...                               # Service key from foursquare.com/developers
OSM_CONTACT_EMAIL=ops@<your-domain>                  # required by the Nominatim policy
# optional: OSM_OVERPASS_URL, OSM_NOMINATIM_URL for a paid or self-hosted OSM service

JOB_SEARCH_PROVIDERS=himalayas,remoteok,jobicy       # free, no keys needed
```

Once a provider is configured, the matching tools (`search_businesses`, `search_freelance_jobs`, `create_opportunity_search`) appear automatically. Results show the provider's credit (`attribution`), and every result links to its source listing.

## Open points to verify with real keys

- The Foursquare place link format (`https://foursquare.com/v/<id>`).
- Whether Foursquare treats saving a business the user chose as a prospect (name and website) as "caching". Ask Foursquare to confirm; the draft below covers it.
- OSM coverage varies by city. Lagos and other Nigerian cities have fewer business websites tagged than European or US cities.

## Permission requests (short drafts)

**To Exa (support or sales):**

> Hi Exa team
> I'm building ClientHunt AI, an app inside Claude and ChatGPT that helps freelancers find businesses to pitch.
> I'd like to use the Exa API to find business websites for my users. Results would be shown to them and some saved in their own prospect lists.
> Does your API licence allow this, or do I need a commercial agreement?
> Thanks
> Joshua

**To Foursquare (developer support):**

> Hi Foursquare team
> I use the Places API pay-as-you-go plan in ClientHunt AI, a client discovery app for freelancers.
> I only cache fsq_place_id and re-fetch details when results are viewed.
> When a user saves one business to their own prospect list, can I keep its name and website in that list?
> Thanks
> Joshua

**To Firecrawl (only if needed later):**

> Hi Firecrawl team
> ClientHunt AI researches public business websites for freelancers and shows the findings to them inside Claude and ChatGPT.
> Can I use Firecrawl for this commercially, and on which plan?
> Thanks
> Joshua
