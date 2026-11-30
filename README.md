# Mock SAML from BoxyHQ

[![Deploy](https://www.herokucdn.com/deploy/button.svg)](https://heroku.com/deploy)
[![Deploy with Vercel](https://vercel.com/button)](<https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fboxyhq%2Fmock-saml&env=APP_URL,ENTITY_ID,PUBLIC_KEY,PRIVATE_KEY,NEXT_PUBLIC_GTM_ID&envDescription=APP_URL%20(Usually%20https%3A%2F%2F%3Cproject-name%3E.vercel.app)%20can%20be%20set%20after%20deployment%20from%20the%20project%20dashboard.%20Set%20to%20''%20if%20not%20applicable.&envLink=https%3A%2F%2Fgithub.com%2Fboxyhq%2Fmock-saml%2Fblob%2Fmain%2F.env.example&project-name=mock-saml>)

Mock SAML is a free SAML 2.0 Identity Provider for testing SAML SSO integrations.

## Namespaces

Try [Mock SAML](https://mocksaml.com/), our free hosted service. Whilst we use the root domain for our own testing you can create your own unique namespace by navigating to [https://mocksaml.com/namespace/any_name_of_your_choice](https://mocksaml.com/namespace/any_name_of_your_choice).

## Custom Attributes

The login page has a **Custom attributes** section. **Add attribute** appends a row with a Name, a NameFormat and a Value; **Remove** deletes that row. Custom attributes are added to the `AttributeStatement` after the default ones (`id`, `email`, `firstName`, `lastName`) and are covered by the Assertion and Response signatures.

- NameFormat: `unspecified` (default), `uri`, `basic`, or **Custom** (any absolute URI).
- Rows sharing the same Name and NameFormat are merged into one attribute with several values.
- Limits: at most 100 rows, Name up to 256 characters (required), Value up to 4096 characters, NameFormat must be an absolute URI. The default names (`id`, `email`, `firstName`, `lastName`) are reserved with the `unspecified` NameFormat. Invalid input is rejected with HTTP 400.

Rows can be prefilled with the `customAttributes` query parameter, a JSON array of `{ name, nameFormat, value }` objects (more than 100 entries are truncated, invalid JSON is ignored with a warning):

```
/saml/login?customAttributes=%5B%7B%22name%22%3A%22department%22%2C%22value%22%3A%22engineering%22%7D%5D
```

To start from a real response, open **Import from a SAML response**, paste the XML (or the base64 `SAMLResponse`) and click **Import attributes**: every `saml:Attribute` (one row per `AttributeValue`, with its NameFormat) replaces the current rows. The `saml:Subject` `NameID` (value and Format) of the pasted response is reused in the generated response (posted as `nameId` / `nameIdFormat`); without an import the NameID is the email address. Parsing is tolerant of malformed XML, and reserved default attributes are skipped.

The auth endpoint accepts the same JSON in a `customAttributes` form field.

## Install

### With Docker

The docker container can be found at [boxyhq/mock-saml](https://hub.docker.com/r/boxyhq/mock-saml).

```bash
docker run \
  -p 4000:4000 \
  -e APP_URL="http://localhost:4000" \
  -e ENTITY_ID="https://saml.example.com/entityid" \
  -e PUBLIC_KEY="<PUBLIC_KEY>" \
  -e PRIVATE_KEY="<PRIVATE_KEY>" \
  -d boxyhq/mock-saml
```

Refer to [env.example](https://github.com/boxyhq/mock-saml/blob/main/.env.example#L5C3-L5C97) for instructions on how to create the key pair.
Replace `<PUBLIC_KEY>` with Base64 encoded value of public key.
Replace `<PRIVATE_KEY>` with Base64 encoded value of private key.

Set `ALLOWED_EMAIL_DOMAINS` to a comma-separated list to control which email domains can sign in. An entry is an exact domain (`example.com`), a subdomain wildcard (`*.ory.dev` matches `abc.ory.dev` but not `ory.dev`), or `*` for any domain. The default is `example.com,example.org`. When the list contains a wildcard, the login form shows a free-text domain field. The login page also accepts `?email=user@domain` to prefill the form.

### Without Docker

```
git clone https://github.com/boxyhq/mock-saml.git
```

```
cd mock-saml
```

Install dependencies

```
npm install
```

Update `.env` with your own keys.

```
cp .env.example .env
```

Build the Next.js app.

```
npm run build
```

Run the Mock SAML server.

```
npm run start
```

## Contributing

Thanks for taking the time to contribute! Contributions make the open-source community a fantastic place to learn, inspire, and create. Any contributions you make are greatly appreciated.

Please try to create bug reports that are:

- _Reproducible._ Include steps to reproduce the problem.
- _Specific._ Include as much detail as possible: which version, what environment, etc.
- _Unique._ Do not duplicate existing opened issues.
- _Scoped to a Single Bug._ One bug per report.

## Community

- [Discord](https://discord.gg/uyb7pYt4Pa) (For live discussion with the Open-Source Community and BoxyHQ team)
- [Twitter](https://twitter.com/BoxyHQ) (Follow us)
- [GitHub Issues](https://https://github.com/boxyhq/mock-saml/issues) (Contributions, report issues and product ideas)
