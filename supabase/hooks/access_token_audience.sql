-- OPTIONAL hardening, applied by hand in the Supabase SQL editor (not by db:migrate).
-- Puts the MCP server URL in the `aud` claim of OAuth access tokens issued to
-- Claude/ChatGPT (tokens that carry a client_id), so the server can insist the
-- token was issued for ClientHunt (set AUTH_AUDIENCE to the same URL).
-- Then enable it: Authentication > Hooks > Custom Access Token > this function.
-- Replace the URL below with your PUBLIC_MCP_URL before running.

create or replace function public.clienthunt_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  claims jsonb := event -> 'claims';
begin
  if claims ? 'client_id' then
    claims := jsonb_set(claims, '{aud}', to_jsonb('https://mcp.clienthuntai.work/mcp'::text));
  end if;
  return jsonb_set(event, '{claims}', claims);
end;
$$;

grant execute on function public.clienthunt_access_token_hook to supabase_auth_admin;
revoke execute on function public.clienthunt_access_token_hook from authenticated, anon, public;
