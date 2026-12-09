import type { OpenAPIV3 } from "openapi-types";

/**
 * Reusable OpenAPI building blocks: security schemes, schemas, and shared responses.
 *
 * The request DTO schemas here are a documentation MIRROR of the Zod validators in
 * `src/helpers/validators.ts` + `src/modules/auth/auth.validator.ts` — they must accept/reject
 * exactly the same values. When a validation rule changes, update it here in the same commit
 * (same discipline as the FE↔BE mirrored schemas). The backend Zod validators remain the single
 * security boundary; this spec is descriptive, not enforcing.
 *
 * Authored against OpenAPI 3.0.3 types (internally consistent under `exactOptionalPropertyTypes`).
 */

type Schema = OpenAPIV3.SchemaObject;
type Response = OpenAPIV3.ResponseObject;

// A syntactically-valid, obviously-fake example password (meets the policy). Not a real credential.
const EXAMPLE_PASSWORD = "Ex4mple!Secret";
// The illustrative variant label reused across the variation and order-line schemas.
const EXAMPLE_VARIANT_LABEL = "Rojo · Redondo";
/** The illustrative client every order/registry example names. */
const EXAMPLE_CLIENT_NAME = "María López";

// A schema `$ref` into `#/components/schemas`.
const schemaRef = (name: string): OpenAPIV3.ReferenceObject => ({
  $ref: `#/components/schemas/${name}`,
});

// ── Shared field schemas (mirror helpers/validators.ts) ─────────────────────────────────────────

const emailField: Schema = {
  type: "string",
  format: "email",
  maxLength: 254,
  description: "RFC 5321 address (max 254 chars). Trimmed and lower-cased server-side.",
  example: "ana.garcia@example.com",
};

const passwordField: Schema = {
  type: "string",
  minLength: 12,
  maxLength: 128,
  description:
    "12–128 characters with at least one lowercase letter, one uppercase letter, one digit, and " +
    "one symbol. Any printable ASCII character except space is allowed; spaces, control characters " +
    "and non-ASCII characters (accents, emoji) are rejected.",
  example: EXAMPLE_PASSWORD,
};

const fullNameField: Schema = {
  type: "string",
  minLength: 5,
  maxLength: 255,
  description: "Letters (including accents), digits, spaces, apostrophes and hyphens.",
  example: "Ana García López",
};

const roleField: Schema = {
  type: "string",
  enum: ["Client", "Admin", "Driver"],
  description: "Human-readable role name derived from the user's role id.",
  example: "Client",
};

const mfaCodeField: Schema = {
  type: "string",
  minLength: 6,
  maxLength: 32,
  description: "A 6-digit TOTP code **or** a 16-character one-time recovery code.",
  example: "123456",
};

// ── Security schemes ────────────────────────────────────────────────────────────────────────────

export const securitySchemes: Record<string, OpenAPIV3.SecuritySchemeObject> = {
  ApiKeyAuth: {
    type: "apiKey",
    in: "header",
    name: "x-api-key",
    description:
      "Shared secret for **non-browser** callers (server-to-server, scripts, Postman). Browser " +
      "requests are trusted by their `Origin` (must equal `APP_HOST`) instead and do NOT send this " +
      "header — so every operation effectively requires *either* a valid `x-api-key` *or* an " +
      "allow-listed browser origin.",
  },
  BearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description:
      "Access token (HS256 JWT, 15-min TTL) returned in the `Authorization` response header on " +
      "login/refresh. Send it as `Authorization: Bearer <token>`. Revocable — every request " +
      "re-checks the DB session.",
  },
  MfaChallengeToken: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description:
      "Short-lived (5-min) MFA challenge token from the first login step, returned in the response " +
      "**body** as `data.mfaToken`. Sent as `Authorization: Bearer <mfaToken>` on " +
      "`/auth/mfa/verify-login` only. Keep it in memory — never persist it.",
  },
  CsrfToken: {
    type: "apiKey",
    in: "header",
    name: "x-csrf-token",
    description:
      "Stateless signed CSRF token issued in the `x-csrf-token` response header on login/refresh. " +
      "Echo it in the `x-csrf-token` request header on every state-changing (non-GET) call.",
  },
  RefreshCookie: {
    type: "apiKey",
    in: "cookie",
    name: "refresh-token",
    description:
      "HttpOnly refresh-token cookie (scoped to `/api/auth`, 30-day TTL) set on login. The browser " +
      "sends it automatically; it is the session anchor for `/auth/refresh` and `/auth/signout`.",
  },
};

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────

export const schemas: Record<string, Schema> = {
  // Error envelope produced by `sendOzariError` (validation, auth, and business errors).
  ErrorResponse: {
    type: "object",
    required: ["message", "status"],
    description: "Standard error envelope returned by application-level handlers.",
    properties: {
      message: {
        type: "string",
        description: "Human-readable, localized message (see `Accept-Language`).",
        example: "Invalid credentials",
      },
      status: { type: "integer", description: "HTTP status code, echoed in the body.", example: 401 },
      subCode: {
        type: "integer",
        description: "Machine-readable sub-code for finer error discrimination (0 = none).",
        default: 0,
        example: 0,
      },
    },
  },

  // Framework-level error shape from the global error handler, request timeout, and CORS rejects.
  // NOTE the different shape (`success` flag, no `status`/`subCode`).
  FrameworkErrorResponse: {
    type: "object",
    required: ["success", "message"],
    description:
      "Shape returned by the framework-level fallbacks (404 unknown route, uncaught 500, 408 " +
      "timeout, CORS 403) — distinct from `ErrorResponse`.",
    properties: {
      success: { type: "boolean", enum: [false], example: false },
      message: { type: "string", example: "Endpoint not found" },
    },
  },

  // Request DTOs
  RegisterRequest: {
    type: "object",
    required: ["fullName", "email", "password", "confirmPassword", "termsAccepted"],
    properties: {
      fullName: fullNameField,
      email: emailField,
      password: passwordField,
      confirmPassword: {
        type: "string",
        description: "Must exactly match `password`.",
        example: EXAMPLE_PASSWORD,
      },
      termsAccepted: {
        type: "boolean",
        enum: [true],
        description: "Must be `true` — the user has accepted the terms.",
        example: true,
      },
    },
  },
  SignInRequest: {
    type: "object",
    required: ["email", "password"],
    description: "The `device-uuid` header is required alongside this body.",
    properties: {
      email: emailField,
      password: {
        type: "string",
        minLength: 1,
        description: "The account password (only non-emptiness is checked on login).",
        example: EXAMPLE_PASSWORD,
      },
    },
  },
  ChangePasswordRequest: {
    type: "object",
    required: ["currentPassword", "newPassword", "confirmPassword"],
    properties: {
      currentPassword: {
        type: "string",
        minLength: 1,
        description: "The current password.",
        example: EXAMPLE_PASSWORD,
      },
      newPassword: passwordField,
      confirmPassword: {
        type: "string",
        description: "Must exactly match `newPassword`.",
        example: "N3w!Passw0rd",
      },
    },
  },
  MfaCodeRequest: {
    type: "object",
    required: ["code"],
    properties: { code: mfaCodeField },
  },
  MfaDisableRequest: {
    type: "object",
    required: ["password"],
    properties: {
      password: {
        type: "string",
        minLength: 1,
        description: "The account password, required to disable 2FA.",
        example: EXAMPLE_PASSWORD,
      },
    },
  },
  ForgotPasswordRequest: {
    type: "object",
    required: ["email"],
    properties: { email: emailField },
  },
  ResetPasswordRequest: {
    type: "object",
    required: ["token", "newPassword", "confirmPassword"],
    properties: {
      token: {
        type: "string",
        minLength: 1,
        description: "The opaque reset token delivered in the emailed link (`?token=`).",
        example: "M2Q0YmYxYzhhOTdlNGQ2ZmIyN2E1ZTgxYzBkM2Y0YjY",
      },
      newPassword: passwordField,
      confirmPassword: {
        type: "string",
        description: "Must exactly match `newPassword`.",
        example: "N3w!Passw0rd",
      },
    },
  },

  // Response payloads (the `data` field of the success envelope)
  UserProfile: {
    type: "object",
    properties: {
      id: { type: "integer", example: 42 },
      email: { type: "string", format: "email", example: "ana.garcia@example.com" },
      fullName: { type: "string", example: "Ana García López" },
      role: roleField,
      mfaEnabled: { type: "boolean", example: false },
      createdAt: { type: "string", format: "date-time", example: "2026-06-01T12:00:00.000Z" },
      updatedAt: { type: "string", format: "date-time", example: "2026-06-15T09:30:00.000Z" },
    },
  },
  UserListItem: {
    type: "object",
    properties: {
      id: { type: "integer", example: 42 },
      email: { type: "string", format: "email", example: "ana.garcia@example.com" },
      fullName: { type: "string", example: "Ana García López" },
      role: roleField,
      createdAt: { type: "string", format: "date-time", example: "2026-06-01T12:00:00.000Z" },
      updatedAt: { type: "string", format: "date-time", example: "2026-06-15T09:30:00.000Z" },
    },
  },
  UserListItemArray: {
    type: "array",
    description: "The list of active users.",
    items: schemaRef("UserListItem"),
  },
  MfaRequiredData: {
    type: "object",
    properties: {
      mfaRequired: { type: "boolean", enum: [true], example: true },
      mfaToken: {
        type: "string",
        description: "Short-lived challenge token — send it to `/auth/mfa/verify-login`.",
        example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.<payload>.<signature>",
      },
    },
  },
  MfaSetupData: {
    type: "object",
    properties: {
      secret: {
        type: "string",
        description: "Base32 TOTP secret for manual entry into an authenticator app.",
        example: "JBSWY3DPEHPK3PXP",
      },
      otpauthUri: {
        type: "string",
        description: "`otpauth://` URI to render as a QR code.",
        example:
          "otpauth://totp/Party%20Rentals:ana.garcia@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Party%20Rentals",
      },
    },
  },
  MfaEnableData: {
    type: "object",
    properties: {
      recoveryCodes: {
        type: "array",
        items: { type: "string" },
        description: "One-time recovery codes — shown ONCE. Tell the user to store them safely.",
        example: ["A1B2-C3D4-E5F6", "G7H8-J9K0-L1M2"],
      },
    },
  },
  HealthData: {
    type: "object",
    properties: {
      status: { type: "string", example: "healthy" },
      database: { type: "string", example: "connected" },
      timestamp: { type: "string", format: "date-time", example: "2026-07-02T13:00:00.000Z" },
    },
  },

  ProductImage: {
    type: "object",
    description:
      "A product photo (R2). Arrays come in display order (`sortOrder`); the primary is FLAGGED, " +
      "not necessarily first — clients open on the flagged photo.",
    properties: {
      id: { type: "integer", example: 1 },
      url: { type: "string", format: "uri", example: "https://cdn.example.com/products/7/hero.webp" },
      isPrimary: { type: "boolean", example: true },
      sortOrder: { type: "integer", example: 0 },
    },
  },
  ProductDetailItem: {
    type: "object",
    description: "A product spec (color, material, dimensions, …).",
    properties: {
      id: { type: "integer", example: 12 },
      detail: { type: "string", example: "Blanco" },
      detailType: { type: "string", example: "Color" },
      detailTypeId: {
        type: "integer",
        description: "The type's lookup id — what the edit form prefills its select with.",
        example: 1,
      },
    },
  },
  ProductListItem: {
    type: "object",
    description:
      "A catalog product. The base fields are visible to every allowed role; the remaining fields " +
      "are **role-projected** (minimum privilege): `inStock`, `available`, `total`, " +
      "`replacementPrice` and `isActive` are **Admin only** (a Client never receives any stock " +
      "information; a Driver cannot read products at all). `available` is DERIVED for Alquiler: " +
      "the fleet minus units out on active rentals (delivered, or pending inside their event window).",
    properties: {
      id: { type: "integer", example: 7 },
      name: { type: "string", example: "Mesa redonda" },
      description: { type: "string", nullable: true, example: "Mesa para 8 personas" },
      businessType: { type: "string", example: "Alquiler" },
      businessTypeId: {
        type: "integer",
        description: "The business type's lookup id (1 = Alquiler, 2 = Venta) — public reference data.",
        example: 1,
      },
      category: { type: "string", example: "Mesas" },
      categoryId: { type: "integer", description: "The category's lookup id.", example: 1 },
      currency: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          iso4217Code: { type: "string", example: "GTQ" },
          name: { type: "string", example: "Quetzal Guatemalteco" },
          symbol: { type: "string", example: "Q" },
        },
      },
      rentPrice: {
        type: "number",
        nullable: true,
        description:
          "Alquiler price per `rentTimeUnit`. On a product WITH variations it is only the DEFAULT the " +
          "variants inherit and may be absent — read `variants[]` for what a variation costs.",
        example: 75,
      },
      sellPrice: { type: "number", nullable: true, description: "Venta price (a default with variations, like `rentPrice`).", example: null },
      rentTimeUnit: { type: "string", nullable: true, description: "Period the rent price is quoted against (Alquiler only).", example: "Día" },
      rentTimeUnitId: { type: "integer", nullable: true, description: "Its lookup id (Alquiler only).", example: 2 },
      securityDeposit: {
        type: "number",
        nullable: true,
        description:
          "Refundable security deposit per unit (Alquiler only) — a public commercial condition like " +
          "the price, so every role receives it. Never part of a price.",
        example: 300,
      },
      images: {
        type: "array",
        description: "The product's SHOWCASE photos only — each option value's photos live under `options[].values[].images`.",
        items: schemaRef("ProductImage"),
      },
      coverImageUrl: {
        type: "string",
        format: "uri",
        description:
          "The photo a card / arrangement tile / picker shows — the first that exists of: the showcase " +
          "primary, the DEFAULT variant's value photo, the first variant's (canonical order) value " +
          "photo, any value's photo (option order, value order); else absent. (An order line never " +
          "uses it — the line shows its own variant's photo.)",
        example: "https://cdn.example.com/products/7/hero.webp",
      },
      options: {
        type: "array",
        description: "Variation axes in their order (label order AND photo precedence) — empty for a product without variations.",
        items: schemaRef("ProductOption"),
      },
      variants: {
        type: "array",
        description:
          "The ACTIVE variants in canonical order (option order, then each option's value order) — " +
          "empty for a product without variations. Exactly one has `isDefault: true`.",
        items: schemaRef("ProductVariant"),
      },
      sharedStock: {
        type: "boolean",
        description:
          "The STOCK MODE of a product with variations (always false without): true = the variants " +
          "are configurations of the SAME units and draw from the product's one pool; false = each " +
          "variant owns its stock.",
        example: false,
      },
      details: { type: "array", items: schemaRef("ProductDetailItem") },
      inStock: {
        type: "boolean",
        description:
          "Availability signal (`available > 0`) — **Admin only**. For a product WITH variants, Σ over " +
          "its active variants (or the one pool when `sharedStock`).",
        example: true,
      },
      available: {
        type: "integer",
        description:
          "Units takeable right now — **Admin only**. Venta: the recorded stock. " +
          "Alquiler: fleet minus units out on active rentals. For a product WITH variants: the Σ of " +
          "its active variants' `available` (`products.quantity` is 0 and never read) — or, when " +
          "`sharedStock`, the product's one pool minus every variant's holds.",
        example: 35,
      },
      total: {
        type: "integer",
        description:
          "The whole rental fleet in circulation (`available` + currently rented) — **Admin only, " +
          "Alquiler only** (absent for Venta, where it would duplicate `available`). Σ over the " +
          "active variants for a product with variants (the pool when `sharedStock`).",
        example: 40,
      },
      replacementPrice: { type: "number", description: "As-new replacement value — **Admin only**.", example: 900 },
      isActive: { type: "boolean", description: "Soft-delete flag — **Admin only**.", example: true },
    },
  },
  ProductOptionValue: {
    type: "object",
    description: "One value of a variation option (\"Rojo\"), with its own photo set (display order, one flagged primary).",
    properties: {
      id: { type: "integer", example: 10 },
      name: { type: "string", example: "Marfil" },
      color: {
        type: "string",
        pattern: "^#[0-9a-f]{6}$",
        description: "Its swatch (`#rrggbb`) — present exactly on the values of a `color` option.",
        example: "#fffff0",
      },
      sortOrder: { type: "integer", example: 0 },
      images: { type: "array", items: schemaRef("ProductImage") },
    },
  },
  ProductOption: {
    type: "object",
    description: "One variation axis (\"Color\"), its values in order.",
    properties: {
      id: { type: "integer", example: 3 },
      name: { type: "string", example: "Color" },
      kind: {
        type: "string",
        enum: ["generic", "color"],
        description: "How it is picked: named values, or named values with a swatch (at most one `color` option per product).",
        example: "color",
      },
      sortOrder: { type: "integer", example: 0 },
      values: { type: "array", items: schemaRef("ProductOptionValue") },
    },
  },
  ProductVariantOverrides: {
    type: "object",
    description:
      "A variant's RAW override columns (**Admin only**) — what the edit form prefills; an absent " +
      "field inherits the product's value. `securityDeposit: 0` = explicitly no deposit for this variant.",
    properties: {
      rentPrice: { type: "number", example: 60 },
      sellPrice: { type: "number" },
      replacementPrice: { type: "number", example: 850 },
      securityDeposit: { type: "number", example: 0 },
      description: { type: "string", example: "Mantel rojo de 3 m" },
    },
  },
  ProductVariantUsage: {
    type: "object",
    description:
      "How order lines use a variant (**Admin only**, `GET /products/{id}` and the PUT response " +
      "only): `lines` = every line that references it (removing it RETIRES it), `holding` = those on " +
      "open or future orders (removing it is a 409 `variantInUse`).",
    properties: {
      lines: { type: "integer", example: 4 },
      holding: { type: "integer", example: 1 },
    },
  },
  ProductVariant: {
    type: "object",
    description:
      "One ACTIVE offered combination with EFFECTIVE prices and deposit (its override, else the " +
      "product's). `quantity`, `available`, `inStock`, `total`, `replacementPrice`, `overrides` and " +
      "`usage` are **Admin only** (role-projected like the product's stock fields); on a " +
      "`sharedStock` product they report the product's one pool.",
    properties: {
      id: { type: "integer", example: 55 },
      valueIds: {
        type: "array",
        description: "Its option value ids, in OPTION order.",
        items: { type: "integer" },
        example: [10, 21],
      },
      label: { type: "string", description: "Its values' names in option order, joined by \" · \".", example: EXAMPLE_VARIANT_LABEL },
      isDefault: {
        type: "boolean",
        description: "Exactly one variant per product: the flagged one, else the first in canonical order.",
        example: true,
      },
      rentPrice: { type: "number", example: 75 },
      sellPrice: { type: "number" },
      securityDeposit: { type: "number", example: 300 },
      description: {
        type: "string",
        description:
          "The variant's OWN text only — shown UNDER the product's `description`, never instead of " +
          "it (absent when it has none).",
        example: "Con flores naturales de temporada",
      },
      imageUrl: {
        type: "string",
        format: "uri",
        description:
          "Its values walked in option order — the first with photos gives its primary (flagged, " +
          "else first); else the showcase primary; else absent.",
        example: "https://cdn.example.com/products/7/rojo.webp",
      },
      quantity: {
        type: "integer",
        description: "Its OWN stock (fleet for Alquiler, shelf for Venta), or the shared pool — **Admin only**.",
        example: 20,
      },
      available: { type: "integer", description: "Same rule as a product's `available` — **Admin only**.", example: 18 },
      inStock: { type: "boolean", description: "`available > 0` — **Admin only**.", example: true },
      total: { type: "integer", description: "**Admin only, Alquiler only**.", example: 20 },
      replacementPrice: { type: "number", description: "EFFECTIVE replacement value — **Admin only**.", example: 900 },
      overrides: schemaRef("ProductVariantOverrides"),
      usage: schemaRef("ProductVariantUsage"),
    },
  },
  ProductVariantOutcome: {
    type: "object",
    description:
      "What a `PUT /products/{id}` did to the variants that left the body (NO-TRASH, reported — the " +
      "UI never guesses): `retired` were referenced by order history and tombstoned; `deleted` were " +
      "hard-deleted.",
    properties: {
      retired: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", example: 54 },
            label: { type: "string", example: "Azul · Cuadrado" },
          },
        },
      },
      deleted: { type: "integer", example: 1 },
    },
  },
  UpdateProductResponse: {
    description:
      "The role-projected product (as in the list), plus `variantOutcome` — present only when the " +
      "save removed at least one variant.",
    allOf: [
      schemaRef("ProductListItem"),
      {
        type: "object",
        properties: { variantOutcome: schemaRef("ProductVariantOutcome") },
      },
    ],
  },
  DeleteProductResponse: {
    type: "object",
    description:
      "Which NO-TRASH branch the delete took: `deleted` (no order ever referenced it — hard delete) " +
      "or `deactivated` (order history keeps a soft-deleted row).",
    properties: {
      outcome: { type: "string", enum: ["deleted", "deactivated"], example: "deactivated" },
    },
  },
  ProductVariantConflict: {
    type: "object",
    description: "One variant whose removal is blocked by HOLDING order lines (409 `variantInUse`).",
    properties: {
      variantId: { type: "integer", example: 55 },
      label: { type: "string", example: EXAMPLE_VARIANT_LABEL },
      orderIds: { type: "array", items: { type: "integer" }, example: [128, 131] },
    },
  },
  Pagination: {
    type: "object",
    properties: {
      page: { type: "integer", example: 1 },
      pageSize: { type: "integer", example: 20 },
      total: { type: "integer", example: 1 },
      totalPages: { type: "integer", example: 1 },
    },
  },
  ProductListResponse: {
    type: "object",
    properties: {
      products: { type: "array", items: schemaRef("ProductListItem") },
      pagination: schemaRef("Pagination"),
    },
  },
  ProductDetailResponse: {
    type: "object",
    properties: {
      product: schemaRef("ProductListItem"),
    },
  },
  CatalogOption: {
    type: "object",
    description: "A seeded lookup row — just enough to render a select option.",
    properties: {
      id: { type: "integer", example: 1 },
      name: { type: "string", example: "Alquiler" },
    },
  },
  ZoneOption: {
    type: "object",
    description:
      "A zone lookup carrying its default delivery fee (zones drive fee pricing). `deliveryFee` is " +
      "absent when the zone has no configured fee (distinct from 0 = free).",
    properties: {
      id: { type: "integer", example: 6 },
      name: { type: "string", example: "Zona 10" },
      deliveryFee: { type: "number", example: 50 },
    },
  },
  ProductCatalog: {
    type: "object",
    description:
      "The reference lists the product create/edit form renders as selects: every ACTIVE row of the " +
      "five seeded lookups.",
    properties: {
      businessTypes: { type: "array", items: schemaRef("CatalogOption") },
      categories: { type: "array", items: schemaRef("CatalogOption") },
      currencies: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", example: 1 },
            name: { type: "string", example: "Quetzal Guatemalteco" },
            iso4217Code: { type: "string", example: "GTQ" },
            symbol: { type: "string", example: "Q" },
          },
        },
      },
      detailTypes: { type: "array", items: schemaRef("CatalogOption") },
      rentTimeUnits: { type: "array", items: schemaRef("CatalogOption") },
    },
  },
  OrderLookup: {
    type: "object",
    description: "A lookup pair as projected on an order (id + display name).",
    properties: {
      id: { type: "integer", example: 1 },
      name: { type: "string", example: "Pendiente" },
    },
  },
  AdvanceOrderRequest: {
    type: "object",
    required: ["toStatusId"],
    description:
      "A lifecycle move, named by its TARGET only — the engine derives whether that's a forward " +
      "step, a rewind, a cancel, or (for a cancelled order) a reopen, and whether the caller may " +
      "make it. An **Admin may name a target several steps away**: the engine resolves the path and " +
      "applies every step in between as its own validated transition, so the audit trail records " +
      "the walk. A Driver is confined to one forward step or an off-ramp on their own orders.",
    properties: {
      toStatusId: {
        type: "integer",
        description:
          "The `service_status` to move into — one of the order's offered `actions`, or (Admin) any " +
          "step on the order's applicable pipeline.",
        example: 3,
      },
      evidence: {
        type: "array",
        description:
          "Photos per TARGET STEP. A multi-step jump documents every demanding step it crosses in " +
          "ONE pass, so the whole walk is validated before anything is written. Keys must have been " +
          "minted by `POST /orders/evidence/upload-url` and sit under the orders' evidence prefix — " +
          "anything else is rejected, so a key can never attach an object from another namespace. " +
          "Duplicates within a step are dropped.",
        items: {
          type: "object",
          required: ["statusId", "keys"],
          properties: {
            statusId: { type: "integer", example: 3 },
            keys: {
              type: "array",
              items: { type: "string", example: "orders/evidence/a1b2c3d4-….jpg" },
            },
          },
        },
      },
      reason: {
        type: "string",
        maxLength: 500,
        description: "Why the order is being cancelled — recorded on a disruptive move.",
        example: "El cliente canceló la fiesta",
      },
      depositCollection: {
        allOf: [schemaRef("DepositCollectionRequest")],
        description:
          "Optional — the delivery dialog's \"¿Se recibió el depósito?\" answer (offered by the " +
          "action's `depositToCollect`), validated like `PUT /orders/{id}/deposit-collection`. " +
          "Applied ONLY when the move enters a DELIVERY-tracking step of an order whose deposit is " +
          "> 0, still PENDING, not cancelled and with no damage report — otherwise silently IGNORED " +
          "(a stale screen never 400s a delivery, and an existing record is never overwritten). Its " +
          "absence never blocks the move.",
      },
    },
  },
  DepositCollectionRequest: {
    type: "object",
    required: ["received"],
    description:
      "Was the security deposit collected? `received: false` WAIVES it and requires a `reason` " +
      "(trimmed, 1–500 chars — internal, never printed); with `received: true` any reason is dropped.",
    properties: {
      received: { type: "boolean", example: false },
      reason: {
        type: "string",
        nullable: true,
        minLength: 1,
        maxLength: 500,
        example: "Entregado a un familiar del cliente",
      },
    },
  },
  OrderEvidenceUploadsRequest: {
    type: "object",
    required: ["files"],
    properties: {
      files: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          required: ["contentType", "contentLength"],
          properties: {
            contentType: { type: "string", example: "image/webp" },
            contentLength: { type: "integer", example: 204800 },
          },
        },
      },
    },
  },
  OrderEvidenceUploadsResponse: {
    type: "object",
    properties: {
      uploads: {
        type: "array",
        items: {
          type: "object",
          properties: {
            uploadUrl: {
              type: "string",
              description: "Short-lived presigned PUT the browser uploads to (directly to R2).",
            },
            key: {
              type: "string",
              description: "The object key — send THIS back with the advance; the server derives the URL.",
            },
            publicUrl: { type: "string" },
          },
        },
      },
    },
  },
  OrderStatusRef: {
    type: "object",
    description:
      "The order's current lifecycle status, carrying the chip tone token the admin configured " +
      "(`colorKey`) so no client keeps an id→colour map of its own.",
    properties: {
      id: { type: "integer", example: 1 },
      name: { type: "string", example: "Pendiente" },
      colorKey: {
        type: "string",
        nullable: true,
        description:
          "Palette TOKEN (amber|indigo|emerald|sky|violet|rose|red|slate), never a CSS class; an " +
          "unknown or absent key renders neutral.",
        example: "amber",
      },
    },
  },
  OrderAction: {
    type: "object",
    description:
      "One move the requesting actor may make on the order, with everything the UI must collect " +
      "first. Produced by the lifecycle engine (`resolveTransitions`), so the offered set already " +
      "respects the role and the order's assignment.",
    properties: {
      kind: {
        type: "string",
        enum: ["forward", "backward", "disruptive"],
        description:
          "`forward`/`backward` walk the pipeline; `disruptive` is the any-time exit (cancel).",
        example: "forward",
      },
      statusId: { type: "integer", example: 5 },
      statusName: { type: "string", example: "En ruta" },
      colorKey: { type: "string", nullable: true, example: "indigo" },
      requiresEvidence: {
        type: "boolean",
        description:
          "The target step demands photo evidence (only ever true on a `forward` move — undoing " +
          "or cancelling is never blocked by a camera).",
        example: false,
      },
      minEvidence: {
        type: "integer",
        description:
          "Resolved photo bounds: the status' own counts when set, else the global " +
          "`orders.evidenceMinPhotos`/`orders.evidenceMaxPhotos` preferences.",
        example: 1,
      },
      maxEvidence: { type: "integer", example: 10 },
      requiresReason: {
        type: "boolean",
        description: "Disruptive moves record a reason (`cancelReason`).",
        example: false,
      },
      inventoryEffect: {
        type: "string",
        enum: ["release", "reclaim", "none"],
        description:
          "What accepting this move does to the goods the order reserves. `release` — units go " +
          "back to the fleet/shelf; `reclaim` — the order takes units again, so the move CAN FAIL " +
          "on availability (409); `none` — the reservation is unchanged (e.g. cancelling an order " +
          "that already finished, which holds nothing to give back). Derived from the statuses' " +
          "`inventoryHold` plus the sale-stock rule, so it stays correct as steps are added or " +
          "re-flagged — clients must state THIS instead of assuming a cancel frees anything.",
        example: "none",
      },
      purgesEvidence: {
        type: "boolean",
        description:
          "True when accepting this move destroys the photos of the step it undoes (a `backward` " +
          "leg out of a step that demanded evidence). The deletion is permanent, including the " +
          "stored objects.",
        example: false,
      },
      tracksEvent: {
        type: "string",
        nullable: true,
        enum: ["DELIVERY", "COLLECTION", null],
        description:
          "Which physical trip this move CONFIRMS, read from the target status's `tracksEvent` — " +
          "so a client can offer navigation on exactly the steps where somebody drives somewhere, " +
          "without knowing any status ids. `null` on every non-travel step and on every `backward`/" +
          "`disruptive` move (undoing a tap is desk work, not a journey).",
        example: "DELIVERY",
      },
      depositToCollect: {
        type: "number",
        nullable: true,
        description:
          "Present ONLY on the `forward` move into a DELIVERY-tracking step of an order whose " +
          "security deposit is still to be confirmed (deposit > 0, collection PENDING, not " +
          "cancelled, no damage report): the NOMINAL deposit to ask about. The dialog then asks " +
          "\"¿Se recibió el depósito?\" and sends `depositCollection` with the advance — it never " +
          "blocks the move.",
        example: 200,
      },
    },
  },
  Coords: {
    type: "object",
    required: ["lat", "lng"],
    description:
      "A map pin. **Always optional**: the delivery ADDRESS TEXT is what the business runs on, and " +
      "the pin only removes the last-hundred-metres ambiguity — every consumer must keep working " +
      "when it is absent. Stored AES-encrypted like the address it belongs to, and rounded to 6 " +
      "decimals (~11 cm) so a dragged pin's float noise never churns the snapshot.",
    properties: {
      lat: { type: "number", format: "double", minimum: -90, maximum: 90, example: 14.634915 },
      lng: { type: "number", format: "double", minimum: -180, maximum: 180, example: -90.506883 },
    },
  },
  OrderStatusCatalogOption: {
    type: "object",
    description:
      "A lifecycle status as the catalog publishes it: the lookup PLUS its declared behavior, so " +
      "clients can render tones, order the filter chips like the real pipeline, and know what a " +
      "step will demand. Evidence counts arrive RESOLVED (per-status override already merged with " +
      "the global preference). Pipeline steps carry `sortOrder`; disruptive off-ramps omit it.",
    properties: {
      id: { type: "integer", example: 3 },
      name: { type: "string", example: "Entregado" },
      sortOrder: { type: "integer", nullable: true, example: 3 },
      isInitial: { type: "boolean", example: false },
      isDisruptive: {
        type: "boolean",
        description: "An any-time exit (Cancelado) rather than a position in the pipeline.",
        example: false,
      },
      inventoryHold: {
        type: "string",
        enum: ["NONE", "WINDOW", "OUT"],
        description:
          "How a rental line in this status affects the fleet: `NONE` (available), `WINDOW` (held " +
          "only during the order's billed period) or `OUT` (the units left the shelf — on the " +
          "truck, at the event, or back but not yet washed: held NOW until \"Listo\"; for a future " +
          "window, until the scheduled pickup or actual collection plus the washing time, and for " +
          "every window once the pickup is overdue).",
        example: "OUT",
      },
      requiresEvidence: { type: "boolean", example: true },
      minEvidence: { type: "integer", example: 1 },
      maxEvidence: { type: "integer", example: 10 },
      appliesTo: {
        type: "string",
        enum: ["ALL", "RENTAL", "SALE"],
        description:
          "Which order modes walk this step — how a purchase-only order finishes at Entregado " +
          "without any hardcoded sale-vs-rental branch.",
        example: "ALL",
      },
      tracksEvent: {
        type: "string",
        enum: ["DELIVERY", "COLLECTION"],
        nullable: true,
        description: "The actual this step stamps (`deliveredAt` / `collectedAt`); absent = none.",
        example: "DELIVERY",
      },
      colorKey: { type: "string", nullable: true, example: "emerald" },
    },
  },
  OrderListItem: {
    type: "object",
    description:
      "An order as the agenda/history list renders it — deliberately lean: who, what kind of " +
      "event, where it stands, when, how big, how much. The PII-heavier snapshots (contact, " +
      "address) and the money breakdown live on the detail response only. `pickupAt` is absent " +
      "on purchase-only orders; the tracking timestamps appear as their steps are confirmed.",
    properties: {
      id: { type: "integer", example: 12 },
      clientName: {
        type: "string",
        description: "Decrypted snapshot of the responsible person captured at order time.",
        example: EXAMPLE_CLIENT_NAME,
      },
      isRegistryClient: {
        type: "boolean",
        description:
          "True when the order belongs to a walk-in client registry rather than a platform user.",
        example: false,
      },
      eventType: schemaRef("OrderLookup"),
      status: schemaRef("OrderStatusRef"),
      nextStatus: {
        allOf: [schemaRef("OrderLookup")],
        nullable: true,
        description:
          "The MODE-AWARE next pipeline step (a purchase-only order never walks the rental-only " +
          "steps), or absent when the order is finished or cancelled. Informational — whether the " +
          "caller may take it is `actions`.",
      },
      progress: {
        type: "object",
        nullable: true,
        description:
          "Where the order stands on its OWN (mode-aware) pipeline: `step` is the 1-based position " +
          "of the current status, `total` the number of steps that pipeline has (`step === total` " +
          "is the finish line — a purchase-only order counts only the steps that apply to it). " +
          "Counted from the configured lifecycle, so adding a step re-scales it. Absent when the " +
          "order sits outside the pipeline (cancelled, or on a status that no longer occupies a slot).",
        required: ["step", "total"],
        properties: {
          step: { type: "integer", minimum: 1, example: 3 },
          total: { type: "integer", minimum: 1, example: 5 },
        },
      },
      actions: {
        type: "array",
        description:
          "Every move the REQUESTING actor may make right now, already narrowed by the lifecycle " +
          "permission matrix (an Admin advances/rewinds/cancels; an assigned Driver advances and " +
          "cancels; nobody else gets anything). Clients render their buttons straight from this.",
        items: schemaRef("OrderAction"),
      },
      holdsInventory: {
        type: "boolean",
        description:
          "Does the order RESERVE anything right now — rental units held by its current status " +
          "(`inventoryHold`), or sale units not yet cancelled/delivered? Derived, never stored. " +
          "Lets a client state a consequence rather than hedge: deleting an order that holds goods " +
          "returns them; deleting a finished or cancelled one changes no inventory at all.",
        example: true,
      },
      paymentStatus: schemaRef("OrderLookup"),
      deliveryAt: { type: "string", format: "date-time" },
      pickupAt: { type: "string", format: "date-time", nullable: true },
      deliveredAt: { type: "string", format: "date-time", nullable: true },
      collectedAt: { type: "string", format: "date-time", nullable: true },
      readyAt: {
        type: "string",
        format: "date-time",
        nullable: true,
        description: "The explicit final \"listo\" press that returned the units to the fleet.",
      },
      cancelledAt: { type: "string", format: "date-time", nullable: true },
      assignee: {
        type: "object",
        nullable: true,
        description: "The assigned driver (the admin is also a driver); absent while unassigned.",
        properties: {
          id: { type: "integer", example: 2 },
          name: { type: "string", example: "Romeo Marroquín" },
        },
      },
      isMine: {
        type: "boolean",
        description:
          "True when the order is assigned to the requesting user — the agenda groups MINE vs the " +
          "rest and shows the per-order quick action only on `isMine` rows.",
        example: true,
      },
      itemCount: {
        type: "integer",
        description: "Total units across the order's active lines.",
        example: 25,
      },
      totalAmount: { type: "number", example: 450 },
      currency: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          name: { type: "string", example: "Quetzal Guatemalteco" },
          iso4217Code: { type: "string", example: "GTQ" },
          symbol: { type: "string", example: "Q" },
        },
      },
      depositSettlementPending: {
        type: "boolean",
        description:
          "True when the order carries a security deposit (> 0), was delivered, is not cancelled, the " +
          "deposit was not recorded as not received (waived), and it has no settlement yet — the " +
          "agenda's \"Depósito pendiente\" flag. A replacement value alone never sets it (the damage " +
          "report stays available on the detail's `securityDeposit.canSettle`).",
        example: false,
      },
    },
  },
  OrderListResponse: {
    type: "object",
    properties: {
      orders: { type: "array", items: schemaRef("OrderListItem") },
      pagination: schemaRef("Pagination"),
    },
  },
  OrderLine: {
    type: "object",
    description:
      "One order line. `isRental` is the line's rent-vs-sale SNAPSHOT (how it was ordered, " +
      "immune to later product edits): rental lines bill per billed day and get picked up; sale " +
      "lines bill once and permanently decrement stock.",
    properties: {
      id: { type: "integer", example: 31 },
      productId: { type: "integer", example: 3 },
      productName: { type: "string", example: "Silla plegable" },
      imageUrl: {
        type: "string",
        format: "uri",
        description:
          "The line's photo — ONE image, never the gallery (the printed documents' row thumbnail): " +
          "its VARIANT's photo first (the variant's values walked in option order, the first with " +
          "photos giving its primary, else its first), then the product's SHOWCASE primary, else " +
          "the showcase's first — never the product's `coverImageUrl` (that falls back to the " +
          "default variant: the wrong colour for this line). Absent when none exists. Live, not a " +
          "snapshot: it follows the catalog's current photos.",
        example: "https://cdn.example.com/products/7/hero.webp",
      },
      variantId: {
        type: "integer",
        description: "The ordered variant (absent for a product without variations). May point at a RETIRED variant.",
        example: 55,
      },
      variantLabel: {
        type: "string",
        description: "The variant's label SNAPSHOT (\"Rojo · Redondo\"), re-derived on every order save like the price.",
        example: EXAMPLE_VARIANT_LABEL,
      },
      isRental: { type: "boolean", example: true },
      quantity: { type: "integer", example: 25 },
      unitaryPrice: { type: "number", example: 6 },
      parcialPrice: { type: "number", example: 150 },
      securityDeposit: {
        type: "number",
        nullable: true,
        description: "Per-unit deposit SNAPSHOT (rental lines only), re-derived on every order save.",
        example: 40,
      },
      replacementPrice: {
        type: "number",
        nullable: true,
        description: "Per-unit replacement value SNAPSHOT (rental lines only) — what a lost unit bills.",
        example: 120,
      },
      damagedQuantity: {
        type: "integer",
        description: "Units recorded as lost/broken by the deposit settlement (0 = none).",
        example: 0,
      },
      damageNote: { type: "string", nullable: true, example: null },
    },
  },
  OrderDamage: {
    type: "object",
    description: "One lost/broken entry of a settlement, priced from the line's snapshot.",
    properties: {
      lineId: { type: "integer", example: 31 },
      productName: { type: "string", example: "Silla plegable" },
      variantId: { type: "integer", description: "The line's variant (absent without variations).", example: 55 },
      variantLabel: { type: "string", description: "The line's variant label snapshot.", example: EXAMPLE_VARIANT_LABEL },
      quantity: { type: "integer", example: 2 },
      unitAmount: { type: "number", example: 120 },
      amount: { type: "number", example: 240 },
      note: { type: "string", nullable: true, example: "Patas rotas" },
    },
  },
  OrderDepositSettlement: {
    type: "object",
    description:
      "What the admin decided after the pickup, with every derived figure: claims = retained + " +
      "damages; the deposit covers what it can (`appliedFromDeposit`), the rest goes back " +
      "(`refundAmount`), and what it cannot cover is owed (`balanceDue`).",
    properties: {
      settledAt: { type: "string", format: "date-time", description: "When it was FIRST settled." },
      retainedAmount: { type: "number", description: "Kept for partial damage; 0 = fully refunded.", example: 50 },
      retainedReason: { type: "string", nullable: true, example: "Manchas de vino en 3 manteles" },
      damages: { type: "array", items: schemaRef("OrderDamage") },
      damagesTotal: { type: "number", example: 240 },
      claimsTotal: { type: "number", example: 290 },
      appliedFromDeposit: { type: "number", example: 200 },
      refundAmount: { type: "number", example: 0 },
      balanceDue: { type: "number", example: 90 },
    },
  },
  OrderSecurityDeposit: {
    type: "object",
    description:
      "The order's refundable security deposit — present only when a rental line carries a deposit " +
      "or a replacement value.",
    properties: {
      total: {
        type: "number",
        description:
          "Σ rental lines' deposit × quantity — collected on top of the order, never in its total. " +
          "The NOMINAL deposit, whatever was collected.",
        example: 200,
      },
      held: {
        type: "number",
        description:
          "The deposit the settlement counts: `total` only when the collection is RECEIVED, 0 while " +
          "PENDING or WAIVED (only money actually received is in hand). The refund, the amount " +
          "applied from the deposit and the balance due are computed from THIS; the retention " +
          "ceiling is the nominal `total`.",
        example: 200,
      },
      collection: {
        allOf: [schemaRef("OrderDepositCollection")],
        nullable: true,
        description: "Absent when `total` is 0 (replacement values only — nothing to collect).",
      },
      canSettle: {
        type: "boolean",
        description: "May a settlement be recorded or changed now (delivered, not cancelled).",
        example: true,
      },
      settlement: { allOf: [schemaRef("OrderDepositSettlement")], nullable: true },
    },
  },
  OrderDepositCollection: {
    type: "object",
    description:
      "Was the deposit actually COLLECTED? PENDING until recorded — at the delivery step (the " +
      "advance's `depositCollection`) or any time via `PUT /orders/{id}/deposit-collection`, before " +
      "or after the damage report. WAIVED = not received (the reason says why). Only RECEIVED " +
      "counts as held: while PENDING or WAIVED the settlement refunds nothing and every claim " +
      "(retention and replacements) is owed as `balanceDue`.",
    properties: {
      status: { type: "string", enum: ["PENDING", "RECEIVED", "WAIVED"], example: "RECEIVED" },
      at: {
        type: "string",
        format: "date-time",
        nullable: true,
        description: "When it was received / waived; absent while PENDING.",
      },
      reason: {
        type: "string",
        nullable: true,
        description: "WAIVED only — an internal note, never printed on a client document.",
      },
      canRecord: {
        type: "boolean",
        description:
          "May it be recorded / changed / cleared now: whenever the order is not cancelled — also " +
          "after the damage report (its money recomputes live from the collection).",
        example: true,
      },
    },
  },
  SettleOrderRequest: {
    type: "object",
    required: ["retainedAmount"],
    description:
      "The settlement's FINAL state (declarative). A line absent from `damages` has no damage. " +
      "`retainedReason` is required exactly when `retainedAmount > 0`. Amounts for damages are " +
      "never sent — each is the line's replacement-value snapshot.",
    properties: {
      retainedAmount: { type: "number", minimum: 0, example: 50 },
      retainedReason: { type: "string", nullable: true, maxLength: 500, example: "Manchas de vino" },
      damages: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          required: ["lineId", "quantity"],
          properties: {
            lineId: { type: "integer", example: 31 },
            quantity: { type: "integer", minimum: 1, example: 2 },
            note: { type: "string", nullable: true, maxLength: 500, example: "Patas rotas" },
          },
        },
      },
    },
  },
  OrderExtra: {
    type: "object",
    description: "An ad-hoc extra charged on the order — every money field may be absent.",
    properties: {
      id: { type: "integer", example: 1 },
      name: { type: "string", example: "Instalación" },
      description: { type: "string", nullable: true },
      quantity: { type: "integer", nullable: true },
      unitaryPrice: { type: "number", nullable: true },
      parcialPrice: { type: "number", nullable: true },
    },
  },
  OrderStatusChange: {
    type: "object",
    description:
      "One transition from the order's append-only status audit trail. `from` is absent on the " +
      "creation row.",
    properties: {
      id: { type: "integer", example: 1 },
      // 3.0 has no nullable-$ref shorthand — the standard allOf wrapper carries the nullability.
      from: { allOf: [schemaRef("OrderLookup")], nullable: true },
      to: schemaRef("OrderLookup"),
      byUserName: { type: "string", example: "Romeo Marroquín" },
      at: { type: "string", format: "date-time" },
    },
  },
  OrderDepositHistoryEntry: {
    type: "object",
    description:
      "One entry of the security deposit's append-only trail. The damage report: RECORDED (first " +
      "settlement), CORRECTED (a later edit) or UNDONE — its money is the outcome as recorded at " +
      "that moment, counted on the HELD deposit (absent on UNDONE). The collection: RECEIVED, " +
      "WAIVED (`note` = the internal reason) or COLLECTION_CLEARED — `depositTotal` = the nominal " +
      "deposit then. Deleted together with the order.",
    properties: {
      id: { type: "integer", example: 1 },
      kind: {
        type: "string",
        enum: ["RECORDED", "CORRECTED", "UNDONE", "RECEIVED", "WAIVED", "COLLECTION_CLEARED"],
        example: "RECORDED",
      },
      note: {
        type: "string",
        nullable: true,
        description: "The waive reason on a WAIVED entry (internal, never printed); absent otherwise.",
      },
      depositTotal: { type: "number", nullable: true, example: 200 },
      claimsTotal: { type: "number", nullable: true, example: 0 },
      refundAmount: { type: "number", nullable: true, example: 200 },
      balanceDue: { type: "number", nullable: true, example: 0 },
      byUserName: { type: "string", example: "Romeo Marroquín" },
      at: { type: "string", format: "date-time" },
    },
  },
  OrderDetail: {
    description:
      "The full order: the list-item fields plus the decrypted contact/address SNAPSHOTS " +
      "(captured at order time — never live registry/user data), the billed period, the money " +
      "breakdown, the lines/extras, and the status audit trail.",
    allOf: [
      schemaRef("OrderListItem"),
      {
        type: "object",
        properties: {
          clientRegistryId: {
            type: "integer",
            nullable: true,
            description:
              "The walk-in client registry this order belongs to — the IDENTITY, as opposed to the " +
              "snapshot texts. Absent on the (future) platform-user variant. The edit form reopens " +
              "on this client; the list projection deliberately omits it.",
            example: 3,
          },
          deliveryContact: { type: "string", example: "WhatsApp 5555-1234" },
          deliveryAddress: { type: "string", example: "Zona 10, 4a avenida 5-55" },
          deliveryCoords: {
            allOf: [schemaRef("Coords")],
            nullable: true,
            description:
              "The delivery's map pin, snapshotted at order time. Absent is normal — a client " +
              "offering navigation falls back to searching `deliveryAddress`.",
          },
          deliveryInstructions: {
            type: "string",
            nullable: true,
            description: "How to get in on arrival, as agreed for THIS order.",
            example: "Portón negro, preguntar por el guardia",
          },
          description: { type: "string", nullable: true },
          comment: { type: "string", nullable: true },
          deliveryAmount: {
            type: "number",
            nullable: true,
            description: "Delivery fee actually charged (admin-set, distance-based).",
          },
          depositAmount: { type: "number", nullable: true, description: "Anticipo recorded so far." },
          paymentMethod: {
            allOf: [schemaRef("CatalogOption")],
            nullable: true,
            description: "How the order is paid (Efectivo / Transferencia); absent until chosen.",
          },
          discountAmount: {
            type: "number",
            nullable: true,
            description: "The whole-order discount, ALREADY subtracted from `totalAmount`.",
            example: 100,
          },
          discountReason: {
            type: "string",
            nullable: true,
            description: "Why — client-facing: the documents print it under the discount row.",
            example: "Cliente frecuente",
          },
          paidAt: { type: "string", format: "date-time", nullable: true },
          cancelReason: { type: "string", nullable: true },
          serviceStart: {
            type: "string",
            format: "date-time",
            description: "Start of the delivery→pickup WINDOW (equals `deliveryAt`).",
          },
          serviceEnd: { type: "string", format: "date-time" },
          billedDays: {
            type: "integer",
            nullable: true,
            description:
              "The days the rental lines were BILLED for: the admin's agreed figure when one was " +
              "set, else the window's own count (per started 24h). Absent on a purchase-only order. " +
              "Never re-derive it from the window — they differ exactly when a figure was agreed.",
            example: 1,
          },
          windowDays: {
            type: "integer",
            nullable: true,
            description:
              "The delivery→pickup window's own day count — present with `billedDays`, so a screen " +
              "can say when the two differ.",
            example: 3,
          },
          lines: { type: "array", items: schemaRef("OrderLine") },
          extras: { type: "array", items: schemaRef("OrderExtra") },
          securityDeposit: { allOf: [schemaRef("OrderSecurityDeposit")], nullable: true },
          statusHistory: { type: "array", items: schemaRef("OrderStatusChange") },
          depositHistory: { type: "array", items: schemaRef("OrderDepositHistoryEntry") },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    ],
  },
  OrderDetailResponse: {
    type: "object",
    properties: {
      order: schemaRef("OrderDetail"),
    },
  },
  OrderCatalog: {
    type: "object",
    description:
      "The reference lists the orders section consumes: event types (with their client " +
      "lead-times), the status vocabularies, the contact types + zones the client-registry form " +
      "needs, and the staff an order can be ASSIGNED to. Active rows, id order.",
    properties: {
      eventTypes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", example: 1 },
            name: { type: "string", example: "Evento familiar" },
            minLeadHours: {
              type: "integer",
              description:
                "Client-side rule: clients create orders only this many hours ahead, and " +
                "edit/cancel only until this many hours before delivery. Admins are unrestricted.",
              example: 24,
            },
          },
        },
      },
      serviceStatuses: {
        type: "array",
        description:
          "The lifecycle statuses in PIPELINE order with the disruptive off-ramps last, each " +
          "carrying its declared behavior (the machine is configured in data).",
        items: schemaRef("OrderStatusCatalogOption"),
      },
      paymentStatuses: { type: "array", items: schemaRef("CatalogOption") },
      paymentMethods: { type: "array", items: schemaRef("CatalogOption") },
      contactTypes: { type: "array", items: schemaRef("CatalogOption") },
      zones: { type: "array", items: schemaRef("ZoneOption") },
      assignableUsers: {
        type: "array",
        description:
          "Staff an order can be assigned to — the deliverable roles (Admin + Driver today). " +
          "Names are decrypted; the role name rides along. The create form's \"Asignar a\" options.",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", example: 2 },
            name: { type: "string", example: "Romeo Marroquín" },
            role: { type: "string", example: "Administrador" },
          },
        },
      },
    },
  },
  CreateOrderRequest: {
    type: "object",
    required: [
      "clientRegistryId",
      "eventTypeId",
      "deliveryAt",
      "deliveryName",
      "deliveryContact",
      "deliveryAddress",
      "assignedUserId",
      "lines",
    ],
    description:
      "Creates an order on behalf of a WALK-IN client (identity = a client registry — the only " +
      "variant mounted today; a platform-user variant is a planned door). `pickupAt` is REQUIRED " +
      "when any line is a rental and FORBIDDEN on a purchase-only order. The delivery fields are " +
      "SNAPSHOTS (text — prefilled from the registry or typed as a one-off venue). Prices are " +
      "derived SERVER-SIDE from each product (rentals bill per started 24h day over the window; " +
      "'Evento'-unit rentals bill flat) — the body never carries money except the admin-set " +
      "delivery fee and optional deposit.",
    properties: {
      clientRegistryId: { type: "integer", example: 3 },
      eventTypeId: { type: "integer", example: 1 },
      deliveryAt: { type: "string", format: "date-time" },
      pickupAt: { type: "string", format: "date-time", nullable: true },
      deliveryName: { type: "string", minLength: 2, maxLength: 255, example: EXAMPLE_CLIENT_NAME },
      deliveryContact: { type: "string", minLength: 2, maxLength: 255, example: "WhatsApp 5555-1234" },
      deliveryAddress: { type: "string", minLength: 5, maxLength: 500, example: "Zona 10, 4a avenida 5-55" },
      deliveryCoords: {
        allOf: [schemaRef("Coords")],
        nullable: true,
        description:
          "OPTIONAL map pin for this delivery, snapshotted alongside the text. Omit it (or send " +
          "null) when there is none — the address text remains authoritative either way. A " +
          "malformed pair is a `400`, never a silently dropped field.",
      },
      deliveryInstructions: {
        type: "string",
        nullable: true,
        maxLength: 500,
        description:
          "How to get IN on arrival (\"portón negro\", \"preguntar por el guardia\") — what a pin " +
          "cannot express, and the one delivery field the DRIVER reads. Prefilled by the form from " +
          "the chosen client address, then freely edited per order and snapshotted like the rest.",
        example: "Portón negro, preguntar por el guardia",
      },
      description: { type: "string", nullable: true, maxLength: 500 },
      comment: { type: "string", nullable: true, maxLength: 500 },
      deliveryAmount: { type: "number", nullable: true, example: 50 },
      depositAmount: { type: "number", nullable: true, example: 100 },
      billedDays: {
        type: "integer",
        nullable: true,
        minimum: 1,
        maximum: 365,
        description:
          "The days the rental lines are billed for, when the admin AGREED a figure other than " +
          "the window's (a pickup delayed for the business's convenience is not more rental). Only " +
          "with a `pickupAt` — on a purchase-only order it is a `400` " +
          "`billedDaysForbiddenForPurchase`. Omit (or null) = the window's own count. Applies to " +
          "per-day (Día) products only; 'Evento' lines stay flat.",
        example: 1,
      },
      discountAmount: {
        type: "number",
        nullable: true,
        description:
          "A whole-order discount, subtracted from lines + delivery. Zero/omitted = none. It may " +
          "bring the total to 0 but never below: past that the answer is a `400` with " +
          "`data.discountExceedsTotal.maxDiscount` (only the server's pricing knows the ceiling).",
        example: 100,
      },
      discountReason: {
        type: "string",
        nullable: true,
        maxLength: 60,
        description:
          "Why the discount was granted — ONE line, printed under the discount row on the " +
          "client's documents. Only alongside a discount (`400` `discountReasonWithoutDiscount`).",
        example: "Cliente frecuente",
      },
      assignedUserId: {
        type: "integer",
        description:
          "Staff member the order is assigned to (an active Admin/Driver — see " +
          "`GET /orders/catalog` `assignableUsers`). **Required**: each logistics event occupies a " +
          "block of its DRIVER's day, so every event needs an owner (the API used to default this " +
          "to the creating admin).",
        example: 2,
      },
      lines: {
        type: "array",
        minItems: 1,
        description:
          "A line's identity is (`productId`, `variantId`): two colours of one product are two " +
          "lines; the same pair twice is a `400` `duplicateLineProduct`.",
        items: {
          type: "object",
          required: ["productId", "quantity"],
          properties: {
            productId: { type: "integer", example: 3 },
            variantId: {
              type: "integer",
              nullable: true,
              description:
                "The ordered variant. REQUIRED when the product has active variants (`400` " +
                "`variantRequired`), FORBIDDEN when it has none (`400` `variantForbidden`); an " +
                "unknown, retired or other-product id is `400` `invalidLineVariant`. Pricing, " +
                "deposit and replacement use the variant's EFFECTIVE values (its override, else the " +
                "product's), and its stock pool is the variant's own.",
              example: 55,
            },
            quantity: { type: "integer", minimum: 1, example: 25 },
          },
        },
      },
    },
  },
  OrderStockConflictItem: {
    type: "object",
    description:
      "One line the requested window cannot satisfy — carried in the creation 409's `data.conflicts` " +
      "so the form can re-offer with the real numbers. A product or variant that vanished (deleted " +
      "or retired) reports `available: 0`.",
    properties: {
      productId: { type: "integer", example: 3 },
      productName: { type: "string", example: "Silla plegable" },
      variantId: { type: "integer", description: "The line's variant (absent without variations).", example: 55 },
      variantLabel: { type: "string", description: "The variant's label.", example: EXAMPLE_VARIANT_LABEL },
      requested: { type: "integer", example: 25 },
      available: { type: "integer", example: 10 },
    },
  },
  OrderAvailabilityRequest: {
    type: "object",
    required: ["deliveryAt", "productIds"],
    description:
      "The live availability probe: a delivery datetime, an OPTIONAL pickup (after delivery when " +
      "present — omit it when no rental window exists yet), 1–200 product ids, and the OPTIONAL " +
      "driver half (`assignedUserId`, plus `excludeOrderId` when an edit re-checks itself).",
    properties: {
      deliveryAt: { type: "string", format: "date-time" },
      pickupAt: { type: "string", format: "date-time", nullable: true },
      productIds: {
        type: "array",
        minItems: 1,
        maxItems: 200,
        items: { type: "integer", example: 3 },
      },
      assignedUserId: {
        type: "integer",
        nullable: true,
        description:
          "The driver whose day would hold these events. Omit it and the response carries NO " +
          "`driver` block — the form simply has nothing to say until the assignee is chosen.",
        example: 2,
      },
      excludeOrderId: {
        type: "integer",
        nullable: true,
        description:
          "The order being EDITED, excluded from BOTH counts — it is holding its own rental units " +
          "and occupies its own two blocks, so without this it would compete with itself and the " +
          "probe would answer a stricter question than the save. Its tracking actuals are also " +
          "read here: an order that was cancelled, or whose events already happened, occupies " +
          "nothing and probes as free.",
        example: 42,
      },
    },
  },
  DriverConflict: {
    type: "object",
    description:
      "One real overlap on the driver's day: the OTHER order's event (`at`/`kind`), WHOSE order it " +
      "is (`clientName`), and WHICH of the checked order's own events it blocks — so the form can " +
      "put the error on the right date input instead of on both. **Admin tier only.**",
    properties: {
      orderId: { type: "integer", example: 42 },
      at: { type: "string", format: "date-time" },
      kind: { type: "string", enum: ["DELIVERY", "COLLECTION"], example: "DELIVERY" },
      blocks: { type: "string", enum: ["DELIVERY", "COLLECTION"], example: "COLLECTION" },
      clientName: {
        type: "string",
        description:
          "The client of the order already on the driver's day — the owner knows orders by " +
          "client, not by number (\"está con la entrega de María López\").",
        example: EXAMPLE_CLIENT_NAME,
      },
    },
  },
  StockHold: {
    type: "object",
    description:
      "One order holding units of a rental STOCK POOL against the requested window — the WHY " +
      "behind `available`, read from the very rows the count subtracts. **Admin tier only**: a " +
      "client never learns who rents what. Reasons — by DATES (the held order is booked, not out " +
      "yet): `OVERLAP` its period overlaps this one; `TURNAROUND_BEFORE` it ends first but its " +
      "units are still being washed when this delivery needs them; `TURNAROUND_AFTER` it starts " +
      "after this one ends, but this order's units would still be in the wash. By WHERE the units " +
      "are (an `OUT` status holds until its scheduled pickup — or its actual collection — plus " +
      "the washing time, and for every window once that pickup is overdue): `ON_ROUTE` on the " +
      "way to the client; `AT_CLIENT` delivered, not collected; `AWAITING_READY` collected and " +
      "still washing when this window starts.",
    required: ["orderId", "clientName", "quantity", "reason"],
    properties: {
      orderId: { type: "integer", example: 42 },
      clientName: { type: "string", example: EXAMPLE_CLIENT_NAME },
      quantity: {
        type: "integer",
        description: "Units of THIS pool the order holds (a shared pool sums its configurations).",
        example: 20,
      },
      reason: {
        type: "string",
        enum: [
          "OVERLAP",
          "TURNAROUND_BEFORE",
          "TURNAROUND_AFTER",
          "ON_ROUTE",
          "AT_CLIENT",
          "AWAITING_READY",
        ],
        example: "OVERLAP",
      },
      overdue: {
        type: "boolean",
        description:
          "Present (true) only when the hold outlived its plan: `AT_CLIENT`/`ON_ROUTE` past its " +
          "pickup time (then it holds every window — when the units return is unknown), or " +
          "`AWAITING_READY` past its washing time — the units free up by updating that order.",
        example: true,
      },
    },
  },
  DriverAvailability: {
    type: "object",
    description:
      "Whether the assigned driver can actually be there. Every field except `available` is " +
      "**Admin tier**: a future client asking whether their window can be served learns only that " +
      "it cannot — never a name, a count, an order, or that the business has one driver.",
    properties: {
      available: { type: "boolean", example: false },
      gapMinutes: {
        type: "integer",
        description:
          "The configured `orders.logisticsSpacingMinutes`, so copy quotes the real number " +
          "instead of hardcoding \"1 hora\".",
        example: 60,
      },
      selfOverlap: {
        type: "boolean",
        description:
          "The order's OWN delivery and collection are closer than the gap — physically " +
          "impossible for one driver, and never checked before this epic.",
        example: false,
      },
      conflicts: { type: "array", items: schemaRef("DriverConflict") },
      driverName: {
        type: "string",
        description:
          "Who is already busy — sent even though the client picked the assignee, so the probe's " +
          "copy and the save's `409` name the driver from ONE source.",
        example: "Ana Ruiz",
      },
    },
  },
  ProductAvailability: {
    type: "object",
    description:
      "One product's availability for the window. `available` is fleet-minus-held for rentals, " +
      "current stock for sales, and `null` for a rental with no pickup window yet. For a product " +
      "WITH variants, `available` is the Σ of its variants' (`null` when any is) and `variants` " +
      "carries each pool — unless `sharedStock`: then `available` is the product's ONE pool and " +
      "every variant reports that same figure (the lines of the product compete for it together). " +
      "`holds` (Admin tier) explain a rental pool's gap: they sit on the product for a plain or " +
      "shared-stock product and on each variant for per-variant pools, absent when nothing is held.",
    properties: {
      productId: { type: "integer", example: 3 },
      available: { type: "integer", nullable: true, example: 10 },
      holds: {
        type: "array",
        description: "Largest holder first. Present only for a rental with a window and holders.",
        items: schemaRef("StockHold"),
      },
      sharedStock: {
        type: "boolean",
        description: "Present only for a product with variants: whether they share one pool.",
        example: false,
      },
      variants: {
        type: "array",
        description: "Per ACTIVE variant (id order) — present only for a product with variants.",
        items: {
          type: "object",
          properties: {
            variantId: { type: "integer", example: 55 },
            available: { type: "integer", nullable: true, example: 6 },
            holds: {
              type: "array",
              description: "This variant's own pool's holders (never on a shared pool's variants).",
              items: schemaRef("StockHold"),
            },
          },
        },
      },
    },
  },
  OrderAvailabilityResponse: {
    type: "object",
    properties: {
      availability: { type: "array", items: schemaRef("ProductAvailability") },
      driver: schemaRef("DriverAvailability"),
    },
  },
  ClientRegistryContact: {
    type: "object",
    properties: {
      id: { type: "integer", example: 1 },
      contactType: schemaRef("CatalogOption"),
      value: { type: "string", example: "5555-1234" },
      isPrincipal: { type: "boolean", example: true },
    },
  },
  ClientRegistryAddress: {
    type: "object",
    properties: {
      id: { type: "integer", example: 1 },
      zone: { allOf: [schemaRef("ZoneOption")], nullable: true },
      address: { type: "string", example: "Zona 10, 4a avenida 5-55" },
      instructions: { type: "string", nullable: true },
      coords: { allOf: [schemaRef("Coords")], nullable: true },
      domicilePrice: { type: "number", nullable: true, example: 50 },
      isFavorite: { type: "boolean", example: true },
    },
  },
  ClientRegistry: {
    type: "object",
    description:
      "A WALK-IN client (the admin's WhatsApp/phone people): the responsible person, their contact " +
      "methods, their delivery addresses, and an optional preferred payment method — all decrypted " +
      "for the admin. Not a platform account.",
    properties: {
      id: { type: "integer", example: 3 },
      name: { type: "string", example: EXAMPLE_CLIENT_NAME },
      notes: { type: "string", nullable: true },
      contacts: { type: "array", items: schemaRef("ClientRegistryContact") },
      addresses: { type: "array", items: schemaRef("ClientRegistryAddress") },
      preferredPaymentMethod: { allOf: [schemaRef("CatalogOption")], nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  ClientRegistryListResponse: {
    type: "object",
    properties: {
      registries: { type: "array", items: schemaRef("ClientRegistry") },
      pagination: schemaRef("Pagination"),
    },
  },
  ClientRegistryResponse: {
    type: "object",
    properties: {
      registry: schemaRef("ClientRegistry"),
    },
  },
  PreferenceSetting: {
    type: "object",
    description:
      "One scalar setting with the BOUNDS the API enforces, so a client can enforce the same ones " +
      "while the admin types (the mirrored-validation doctrine, applied to settings). Deliberately " +
      "carries no label or help text: that is copy, and the frontend owns it.\n\n" +
      "**Discriminated by `type`.** An `int` carries `min`/`max`; a `text` carries `minLength`/" +
      "`maxLength` and `multiline`. `multiline: false` is a RULE, not a rendering hint — the API " +
      "rejects a line break in such a value, because a business name spanning two lines is a " +
      "broken letterhead rather than a name.",
    required: ["key", "type", "value", "group"],
    properties: {
      key: { type: "string", example: "orders.turnaroundMinutes" },
      type: { type: "string", enum: ["int", "text"], example: "int" },
      value: {
        oneOf: [{ type: "integer" }, { type: "string" }],
        description: "An integer for `type: int`, a string for `type: text`.",
        example: 120,
      },
      min: { type: "integer", description: "`int` only.", example: 0 },
      max: { type: "integer", description: "`int` only.", example: 1440 },
      minLength: {
        type: "integer",
        description: "`text` only. 0 = the empty value is a legitimate choice; ≥1 = required.",
        example: 2,
      },
      maxLength: { type: "integer", description: "`text` only.", example: 120 },
      multiline: {
        type: "boolean",
        description: "`text` only. False ⇒ line breaks are rejected.",
        example: false,
      },
      group: {
        type: "string",
        description:
          "Grouping token (`orders`, `evidence`, `documents`) the screen lays its cards out by.",
        example: "orders",
      },
    },
  },
  CatalogRow: {
    type: "object",
    description:
      "One manageable catalog row, uniform across every catalog so a client renders them all with " +
      "one list. The extras are explicit rather than a generic bag — there are only three in the " +
      "whole system.",
    properties: {
      id: { type: "integer", example: 1 },
      name: { type: "string", example: "Evento familiar" },
      description: { type: "string", nullable: true },
      isActive: {
        type: "boolean",
        description: "Publication flag, NOT deletion. Unpublished rows are returned here (this is where it is edited).",
        example: true,
      },
      minLeadHours: {
        type: "integer",
        description: "Event types only — the client-side lead time before a delivery.",
        example: 24,
      },
      deliveryFee: {
        type: "number",
        description:
          "Zones only — the DEFAULT fee for addresses in the zone. ABSENT means not configured, " +
          "which is a different answer from 0 (free).",
        example: 50,
      },
      municipalityId: { type: "integer", description: "Zones only.", example: 4 },
      bankKey: {
        type: "string",
        nullable: true,
        enum: ["banrural", "bac", null],
        description:
          "Bank accounts only — a TOKEN naming the logo a document prints, never a bank name. " +
          "`null` = \"sin logo\", always legal, so an account at any other bank is still usable.",
        example: "banrural",
      },
      accountType: {
        type: "string",
        description: "Bank accounts only — \"Monetaria\", \"Ahorro\"… Free text: bank product names vary.",
        example: "Monetaria",
      },
      accountNumber: {
        type: "string",
        description:
          "Bank accounts only — DECRYPTED from `account_number_kms`. Stored AES-256-GCM encrypted " +
          "at rest and returned only through this Admin-only endpoint.",
        example: "3-456-78901-2",
      },
      holder: {
        type: "string",
        description: "Bank accounts only — DECRYPTED from `holder_kms`.",
        example: "Party Rentals GT, S.A.",
      },
      isReferenced: {
        type: "boolean",
        description:
          "Is anything pointing at this row? Lets a client's delete confirmation name the outcome " +
          "up front (destroyed vs unpublished) instead of hedging. The server re-decides under the " +
          "transaction that acts, so this is a preview, not the authority. Absent on " +
          "`municipalities`, which are plain reference data nobody deletes here.",
        example: false,
      },
    },
  },
  StatComparison: {
    type: "object",
    required: ["current", "previous"],
    description:
      "A figure paired with the same figure for the period before it. `deltaPercent` is **absent " +
      "when `previous` is 0** — every '+100%' or '+∞%' on a month that started from nothing is a " +
      "lie dressed as insight, so the client renders 'sin comparación' instead.",
    properties: {
      current: { type: "number", example: 12400 },
      previous: { type: "number", example: 9800 },
      deltaPercent: { type: "number", nullable: true, example: 26.5 },
    },
  },

  UpNextItem: {
    allOf: [
      schemaRef("OrderListItem"),
      {
        type: "object",
        description:
          "An order in the up-next queue, represented by the single event it still has to perform. " +
          "It EXTENDS the list item so `actions` comes from the same lifecycle projection the " +
          "agenda uses, and adds the delivery snapshots a driver needs to actually get there.",
        properties: {
          event: {
            type: "object",
            required: ["kind", "at", "isOverdue", "minutesUntil"],
            properties: {
              kind: { type: "string", enum: ["DELIVERY", "COLLECTION"] },
              at: { type: "string", format: "date-time", example: "2026-08-01T14:00:00.000Z" },
              isOverdue: {
                type: "boolean",
                description:
                  "Its time has passed and it still has not happened — measured from the ACTUALS, " +
                  "never from a status id.",
                example: false,
              },
              minutesUntil: {
                type: "integer",
                description:
                  "Whole minutes until `at`, negative once overdue. Computed against the payload's " +
                  "`generatedAt` so a skewed device clock cannot contradict the server.",
                example: 30,
              },
            },
          },
          deliveryAddress: { type: "string", example: "Zona 10, 4a avenida 5-55" },
          deliveryCoords: { allOf: [schemaRef("Coords")], nullable: true },
          deliveryInstructions: { type: "string", nullable: true, example: "Portón negro" },
          deliveryContact: { type: "string", example: "5555-1234" },
        },
      },
    ],
  },

  CalendarStatusResponse: {
    type: "object",
    description:
      "The calendar settings screen in one payload. Never an access or refresh token; the feed " +
      "URL IS a secret and is returned deliberately, because an admin must be able to copy it onto " +
      "another device.",
    properties: {
      calendar: {
        type: "object",
        properties: {
          google: {
            type: "object",
            description:
              "The OAuth grant. `connected` is whether a row exists at all; `isActive` is whether " +
              "it is paused — a revoked grant deactivates itself on the next attempt rather than " +
              "being retried forever.",
            properties: {
              connected: { type: "boolean", example: true },
              isActive: { type: "boolean", example: true },
              accountEmail: {
                type: "string",
                nullable: true,
                description: "Which Google account, so an admin can tell they linked the right one.",
              },
            },
          },
          feed: {
            type: "object",
            description: "The ICS subscription. Absent `url` ⇒ none has been minted yet.",
            properties: {
              isActive: { type: "boolean", example: true },
              url: { type: "string", nullable: true },
            },
          },
          reminderMinutes: {
            type: "integer",
            description:
              "The `calendar.reminderMinutes` preference — ONE lead time for both transports, so a " +
              "phone and a laptop cannot disagree about the same job. Clamped again at write time " +
              "against the time actually remaining, so an order booked inside the window still " +
              "gets its reminder.",
            example: 1440,
          },
          googleAvailable: {
            type: "boolean",
            description:
              "Whether the deployment has Google OAuth credentials. `false` ⇒ offer the ICS feed " +
              "only, and say why.",
            example: true,
          },
        },
      },
    },
  },

  CalendarAuthorizeResponse: {
    type: "object",
    properties: {
      authorizeUrl: {
        type: "string",
        description: "Google's consent page, with the signed `state` already attached.",
      },
    },
  },

  CalendarFeedResponse: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description:
          "The private subscription URL. Regenerating replaces it, which is also how it is revoked.",
      },
    },
  },

  DashboardResponse: {
    type: "object",
    description:
      "The admin home screen. Every figure is a snapshot of the same `generatedAt` instant — the " +
      "whole point of answering it in one call rather than six.",
    properties: {
      dashboard: {
        type: "object",
        properties: {
          generatedAt: { type: "string", format: "date-time" },
          upNext: {
            type: "array",
            description:
              "ORDERS, not events, earliest next event first: every order whose next event falls " +
              "before the end of today's business day (overdue ones included) and nothing after it " +
              "(a quiet day is an empty array), capped at 50. An order delivering at 14:00 and " +
              "collecting at 14:30 occupies one slot showing the delivery; confirming that delivery " +
              "puts the same order back in the queue carrying its collection, re-sorted against " +
              "everyone else. Ties break on id so the queue never reshuffles on a refetch.",
            items: schemaRef("UpNextItem"),
          },
          today: {
            type: "object",
            description:
              "\"Today\" is the BUSINESS day (America/Guatemala, 00:00–24:00), never the server's " +
              "UTC day.",
            properties: {
              deliveries: {
                type: "integer",
                description: "Deliveries scheduled today, done or not.",
                example: 4,
              },
              deliveriesDone: {
                type: "integer",
                description: "Of `deliveries`, those already delivered.",
                example: 1,
              },
              collections: {
                type: "integer",
                description: "Collections scheduled today, done or not.",
                example: 2,
              },
              collectionsDone: {
                type: "integer",
                description: "Of `collections`, those already collected.",
                example: 0,
              },
              overdue: {
                type: "integer",
                description:
                  "Pending events whose time has already passed (`overdueDeliveries + " +
                  "overdueCollections`).",
                example: 1,
              },
              overdueDeliveries: { type: "integer", example: 1 },
              overdueCollections: { type: "integer", example: 0 },
              active: {
                type: "integer",
                description:
                  "Orders neither finished nor cancelled = `activeToDeliver + activeToCollect + " +
                  "activeToClose`.",
                example: 9,
              },
              activeToDeliver: {
                type: "integer",
                description: "Open and not delivered yet.",
                example: 5,
              },
              activeToCollect: {
                type: "integer",
                description: "Open, delivered, with a pickup not collected yet.",
                example: 3,
              },
              activeToClose: {
                type: "integer",
                description:
                  "Open with the work done (collected, or a delivered purchase) — only marking it " +
                  "finished is missing.",
                example: 1,
              },
            },
          },
          tomorrow: {
            type: "object",
            description:
              "TOMORROW as ONE count: the live orders to DELIVER on the next business day, not " +
              "delivered yet (a delivery made early drops out), plus their delivery SUMMARY per product. " +
              "Collections are deliberately not counted — an order only collected tomorrow is " +
              "absent; one delivering tomorrow counts whenever it comes back.",
            properties: {
              period: {
                type: "object",
                description: "The business day counted, half-open `[from, to)`.",
                properties: {
                  from: { type: "string", format: "date-time" },
                  to: { type: "string", format: "date-time" },
                },
              },
              deliveries: {
                type: "integer",
                description:
                  "Orders whose delivery falls tomorrow and is still pending — one order has one " +
                  "delivery, so this is orders and deliveries at once.",
                example: 3,
              },
              products: {
                type: "array",
                description:
                  "The delivery summary: the active lines of exactly the orders `deliveries` counts, " +
                  "summed per product and variation (three orders of 6, 2 and 3 tables are 11). " +
                  "Rented and sold lines count together; two variations of one product stay apart. " +
                  "The product with the most units first, its variations side by side (biggest " +
                  "first), names breaking ties. Empty when nothing goes out.",
                items: {
                  type: "object",
                  required: ["productId", "name", "quantity"],
                  properties: {
                    productId: { type: "integer", example: 4 },
                    variantId: {
                      type: "integer",
                      description: "Present only for a product with variations.",
                      example: 10,
                    },
                    name: { type: "string", description: "The product's current name.", example: "Mesa redonda" },
                    variantLabel: {
                      type: "string",
                      description: "The variation's label, from the newest line's snapshot.",
                      example: "Blanca",
                    },
                    quantity: {
                      type: "integer",
                      description: "Units across every order delivering tomorrow.",
                      example: 11,
                    },
                    imageUrl: {
                      type: "string",
                      description:
                        "The line's photo: the variation's first, else the product's showcase. " +
                        "Absent when neither exists.",
                    },
                  },
                },
              },
            },
          },
          month: {
            type: "object",
            properties: {
              period: {
                type: "object",
                description: "Half-open `[from, to)`, so an order on a boundary belongs to one month.",
                properties: {
                  from: { type: "string", format: "date-time" },
                  to: { type: "string", format: "date-time" },
                },
              },
              revenue: schemaRef("StatComparison"),
              orders: schemaRef("StatComparison"),
              averageOrder: schemaRef("StatComparison"),
              collected: {
                allOf: [schemaRef("StatComparison")],
                description:
                  "Money actually RECEIVED this month, scoped by `paidAt` — the one monthly figure " +
                  "not scoped by delivery date, and deliberately so. `revenue` is what the month's " +
                  "work is worth; this is what came in. An order delivered in July and settled in " +
                  "August is July's revenue and August's cash, and the gap between them is what " +
                  "`outstanding` totals.",
              },
              cancelled: {
                allOf: [schemaRef("StatComparison")],
                description:
                  "Orders CANCELLED this month, scoped by delivery date like every figure here. " +
                  "Excluded from `revenue`/`orders` (they are neither income nor work in progress) " +
                  "and counted separately, because a cancellation is the one number on this screen " +
                  "that reports work LOST rather than done.",
              },
            },
          },
          outstanding: {
            type: "object",
            description:
              "Money on non-cancelled, unpaid orders, net of deposits. Clamped per order at zero — " +
              "a deposit larger than its total is a slip and must not shrink the headline figure.",
            properties: {
              amount: { type: "number", example: 3150 },
              orders: { type: "integer", example: 7 },
            },
          },
          revenueTrend: {
            type: "array",
            description:
              "Twelve months ending with the current (partial) one, oldest first. Months with no " +
              "business are present as explicit zeros — a gap must read as 'nothing happened', " +
              "never as a missing bar.",
            items: {
              type: "object",
              properties: {
                month: { type: "string", example: "2026-08" },
                revenue: { type: "number", example: 12400 },
                orders: { type: "integer", example: 28 },
              },
            },
          },
          topProducts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                productId: { type: "integer", example: 3 },
                name: { type: "string", example: "Silla Tiffany" },
                quantity: { type: "integer", example: 240 },
                revenue: { type: "number", example: 4800 },
              },
            },
          },
          statusSplit: {
            type: "array",
            description: "Live orders per lifecycle status, busiest first.",
            items: {
              type: "object",
              properties: {
                statusId: { type: "integer", example: 1 },
                name: { type: "string", example: "Pendiente" },
                colorKey: { type: "string", nullable: true, example: "amber" },
                count: { type: "integer", example: 6 },
              },
            },
          },
          deposits: {
            type: "object",
            description:
              "The security-deposit corner: delivered orders whose deposit is still open (same " +
              "predicate as the list's `depositSettlementPending`; `items` = the oldest deliveries, " +
              "capped at 5) and the outcome of settlements first recorded this month.",
            properties: {
              pending: {
                type: "object",
                properties: {
                  orders: { type: "integer", example: 2 },
                  amount: {
                    type: "number",
                    description: "Σ their HELD deposits — only RECEIVED ones count (money in hand).",
                    example: 400,
                  },
                  items: { type: "array", items: schemaRef("OrderListItem") },
                },
              },
              month: {
                type: "object",
                properties: {
                  settled: { type: "integer", example: 4 },
                  refunded: { type: "number", example: 520 },
                  retained: { type: "number", example: 30 },
                  replacements: { type: "number", example: 120 },
                  balanceDue: { type: "number", example: 40 },
                },
              },
            },
          },
          currency: {
            type: "object",
            description:
              "The reporting currency — the newest live order's. The business is single-currency; " +
              "if that ever changes, every total here has to become per-currency.",
            properties: {
              id: { type: "integer", example: 1 },
              iso4217Code: { type: "string", example: "GTQ" },
              name: { type: "string", example: "Quetzal Guatemalteco" },
              symbol: { type: "string", example: "Q" },
            },
          },
        },
      },
    },
  },

  AccountPreferences: {
    type: "object",
    required: ["orderBilledDays"],
    description:
      "The signed-in person's OWN working preferences — how *I* work, as opposed to the business " +
      "rules under `/preferences`. They follow the person to every device. `null` always means the " +
      "default behaviour, so an account that never saved anything reads as all-`null`.",
    properties: {
      orderBilledDays: {
        type: "integer",
        nullable: true,
        minimum: 1,
        maximum: 365,
        description:
          "How the order form fills its billed days. `null` (default) = from the delivery→pickup " +
          "dates, re-derived whenever they change; N = every new order starts at N days whatever " +
          "the dates say. The field stays editable per order either way.",
        example: 1,
      },
    },
  },
  AccountPreferencesResponse: {
    type: "object",
    properties: {
      preferences: schemaRef("AccountPreferences"),
    },
  },
  TermsResponse: {
    type: "object",
    required: ["terms"],
    description:
      "The business's terms as the admin wrote them, newlines included. An EMPTY string means none " +
      "have been published — a valid configuration, so a client offers nothing to read rather than " +
      "reporting an error.",
    properties: {
      terms: {
        type: "string",
        example:
          "Cualquier daño ocasionado al mobiliario será cobrado según el precio de reposición.",
      },
    },
  },
  RegistrationStatusResponse: {
    type: "object",
    required: ["open"],
    description:
      "Whether `POST /auth/user` accepts new accounts in this environment (a deployed environment " +
      "is open only while its switch says so); the app hides the sign-up link and form when " +
      "`false`.",
    properties: {
      open: { type: "boolean", example: false },
    },
  },
  PreferencesResponse: {
    type: "object",
    properties: {
      settings: { type: "array", items: schemaRef("PreferenceSetting") },
      catalogs: {
        type: "object",
        description: "Every admin-manageable catalog, unpublished rows included.",
        properties: {
          eventTypes: { type: "array", items: schemaRef("CatalogRow") },
          contactTypes: { type: "array", items: schemaRef("CatalogRow") },
          zones: { type: "array", items: schemaRef("CatalogRow") },
          paymentMethods: { type: "array", items: schemaRef("CatalogRow") },
          productCategories: { type: "array", items: schemaRef("CatalogRow") },
          productDetailTypes: { type: "array", items: schemaRef("CatalogRow") },
          bankAccounts: { type: "array", items: schemaRef("CatalogRow") },
        },
      },
      municipalities: {
        type: "array",
        description:
          "Reference data the ZONE form picks from — active rows only. NOT admin-managed here: the " +
          "geo tables are shared reference data, not business taxonomy.",
        items: schemaRef("CatalogRow"),
      },
    },
  },
  PreferenceSettingsResponse: {
    type: "object",
    properties: {
      settings: { type: "array", items: schemaRef("PreferenceSetting") },
    },
  },
  UpdatePreferenceSettingsRequest: {
    type: "object",
    required: ["settings"],
    description:
      "The FULL editable set. A partial body would make \"unchanged\" and \"cleared\" " +
      "indistinguishable, and an unknown or not-yet-honoured key is rejected rather than ignored.",
    properties: {
      settings: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["key", "value"],
          properties: {
            key: { type: "string", example: "orders.turnaroundMinutes" },
            value: {
              oneOf: [{ type: "integer" }, { type: "string" }],
              description:
                "Must match the setting's declared `type`: an integer inside `[min, max]`, or a " +
                "string trimmed into `[minLength, maxLength]` (and free of line breaks unless the " +
                "setting is `multiline`).",
              example: 180,
            },
          },
        },
      },
    },
  },
  CatalogRowRequest: {
    type: "object",
    required: ["name", "isActive"],
    description:
      "A catalog row's full state. Which EXTRA fields are read depends on the catalog (the registry " +
      "declares them), so a stray field for another catalog is simply dropped rather than written " +
      "somewhere it doesn't belong.",
    properties: {
      name: { type: "string", minLength: 2, maxLength: 100, example: "Boda" },
      description: { type: "string", maxLength: 500, nullable: true },
      isActive: { type: "boolean", example: true },
      minLeadHours: {
        type: "integer",
        minimum: 0,
        description: "`event-types` only. Omitted on create ⇒ the column's default (24).",
        example: 48,
      },
      deliveryFee: {
        type: "number",
        nullable: true,
        description: "`zones` only. `null`/omitted = not configured (NOT free).",
        example: 50,
      },
      municipalityId: {
        type: "integer",
        description: "`zones` only, REQUIRED there — must be an active municipality.",
        example: 4,
      },
      bankKey: {
        type: "string",
        nullable: true,
        enum: ["banrural", "bac", null],
        description:
          "`bank-accounts` only. `null`/omitted/`\"\"` = \"sin logo\". Any OTHER value is rejected: " +
          "the token's only job is to name a logo we ship, so an unknown one would save happily " +
          "and then render nothing, with no error to explain it.",
        example: "banrural",
      },
      accountType: {
        type: "string",
        minLength: 2,
        maxLength: 40,
        description: "`bank-accounts` only, REQUIRED there.",
        example: "Monetaria",
      },
      accountNumber: {
        type: "string",
        minLength: 4,
        maxLength: 34,
        description:
          "`bank-accounts` only, REQUIRED there. Sent in PLAINTEXT and encrypted the moment it is " +
          "written (`account_number_kms`).",
        example: "3-456-78901-2",
      },
      holder: {
        type: "string",
        minLength: 2,
        maxLength: 120,
        description: "`bank-accounts` only, REQUIRED there. Encrypted at rest (`holder_kms`).",
        example: "Party Rentals GT, S.A.",
      },
    },
  },
  CatalogRowResponse: {
    type: "object",
    properties: {
      row: schemaRef("CatalogRow"),
    },
  },
  DeleteCatalogRowResponse: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: ["deleted", "deactivated"],
        description:
          "`deleted` — nothing referenced the row, it is gone. `deactivated` — something does, so it " +
          "was unpublished instead and existing records keep resolving their names.",
        example: "deactivated",
      },
    },
  },
  CreateClientRegistryRequest: {
    type: "object",
    required: ["name", "contacts"],
    description:
      "Creates a walk-in client registry: a name (looser than the account full-name policy), " +
      "optional notes, 1–10 contacts (at most one flagged principal — the first becomes principal " +
      "when none is), 0–10 addresses (optional seeded zone; same single-favorite rule; a walk-in " +
      "may have none and type one per order) and an optional preferred payment method.",
    properties: {
      name: { type: "string", minLength: 2, maxLength: 255, example: EXAMPLE_CLIENT_NAME },
      notes: { type: "string", nullable: true, maxLength: 500 },
      contacts: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: {
          type: "object",
          required: ["contactTypeId", "value"],
          properties: {
            contactTypeId: { type: "integer", example: 1 },
            value: { type: "string", minLength: 2, maxLength: 255, example: "5555-1234" },
            isPrincipal: { type: "boolean" },
          },
        },
      },
      addresses: {
        type: "array",
        minItems: 0,
        maxItems: 10,
        items: {
          type: "object",
          required: ["address"],
          properties: {
            zoneId: { type: "integer", nullable: true, example: 6 },
            address: { type: "string", minLength: 5, maxLength: 500 },
            instructions: { type: "string", nullable: true, maxLength: 500 },
            coords: { allOf: [schemaRef("Coords")], nullable: true },
            domicilePrice: { type: "number", nullable: true },
            isFavorite: { type: "boolean" },
          },
        },
      },
      preferredPaymentMethodId: {
        type: "integer",
        nullable: true,
        description: "The client's default payment method (pre-selects the order's method); optional.",
        example: 1,
      },
    },
  },
  ProductVariationImageRequest: {
    type: "object",
    description:
      "One photo slot of an option value's set: exactly ONE of `id` (update only — a kept photo of " +
      "this product from ANY set; a photo may move between sets) or `key` (a new upload minted by " +
      "`/products/images/upload-url`). Array order = `sortOrder`; at most one `isPrimary` per set " +
      "(default: the first).",
    properties: {
      id: { type: "integer", example: 7 },
      key: { type: "string", example: "products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.jpg" },
      isPrimary: { type: "boolean", example: true },
    },
  },
  ProductOptionRequest: {
    type: "object",
    required: ["name", "values"],
    description:
      "One variation axis (array order = `sortOrder`: label order AND photo precedence). `id` is " +
      "update-only (a kept option of THIS product). Names: 1–40 chars (`variationNameRegex`), unique " +
      "per product case/accent-insensitively. 1–20 values. A `color` option's values each REQUIRE " +
      "a `color` (`400` `valueColorRequired` / `invalidValueColor`); a generic option's values may " +
      "not carry one (`valueColorForbidden`).",
    properties: {
      id: { type: "integer", example: 3 },
      name: { type: "string", minLength: 1, maxLength: 40, example: "Color" },
      kind: {
        type: "string",
        enum: ["generic", "color"],
        default: "generic",
        description:
          "How the option is picked; absent = `generic`. At most ONE `color` option per product " +
          "(`400` `multipleColorOptions`); any other value is `400` `invalidOptionKind`.",
        example: "color",
      },
      values: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          required: ["key", "name", "images"],
          properties: {
            id: {
              type: "integer",
              description: "Update only: a kept value of THIS option (moving a value to another option is a `400`).",
              example: 10,
            },
            key: {
              type: "string",
              pattern: "^[A-Za-z0-9_-]{1,40}$",
              description: "Client-minted handle, unique in the body — variants reference values ONLY by key.",
              example: "v10",
            },
            name: {
              type: "string",
              minLength: 1,
              maxLength: 40,
              description: "Unique within its option (case/accent-insensitive).",
              example: "Marfil",
            },
            color: {
              type: "string",
              pattern: "^#[0-9a-fA-F]{6}$",
              description: "The swatch — required on a `color` option's values, forbidden otherwise; stored lowercased.",
              example: "#FFFFF0",
            },
            images: {
              type: "array",
              maxItems: 6,
              items: schemaRef("ProductVariationImageRequest"),
            },
          },
        },
      },
    },
  },
  ProductVariantRequest: {
    type: "object",
    required: ["valueKeys"],
    description:
      "One OFFERED combination. `id` is update-only (an ACTIVE variant of this product — its stock " +
      "and holds carry over, even when its combination changes). Overrides follow the product's " +
      "business type — Alquiler: `rentPrice`/`replacementPrice`/`securityDeposit`; Venta: " +
      "`sellPrice` only; anything else is `400` `variantPricingMismatch`. Absent = inherit the " +
      "product's value — and every variant must END UP with a price, its own or the product's " +
      "default (`400` `variantPriceRequired`). On EFFECTIVE values the deposit may not exceed the " +
      "replacement (`400` `variantSecurityDepositAboveReplacement`).",
    properties: {
      id: { type: "integer", example: 55 },
      valueKeys: {
        type: "array",
        description: "Exactly one value key per option; unique combination per product.",
        items: { type: "string" },
        example: ["v10", "t2"],
      },
      quantity: {
        type: "integer",
        minimum: 0,
        maximum: 5000,
        description:
          "The variant's OWN stock — REQUIRED unless the product's `sharedStock` is true, where it is " +
          "FORBIDDEN (`400` `variantQuantityWithSharedStock`; the pool is the product's `quantity`).",
        example: 20,
      },
      rentPrice: { type: "number", minimum: 0, example: 60 },
      sellPrice: { type: "number", minimum: 0 },
      replacementPrice: { type: "number", minimum: 0, description: "Cannot be cleared per variant — absent inherits.", example: 850 },
      securityDeposit: { type: "number", minimum: 0, description: "`0` = explicitly NO deposit for this variant.", example: 0 },
      description: { type: "string", minLength: 5, maxLength: 500 },
      isDefault: { type: "boolean", description: "At most one variant may be the default.", example: true },
    },
  },
  CreateProductRequest: {
    type: "object",
    required: ["businessTypeId", "categoryId", "currencyId", "name"],
    description:
      "**Body limit 100kb** (this route and `PUT /products/{id}` only — every other route is 10kb). " +
      "Creates a product (+ nested details + gallery images). The CONDITIONAL price rule applies by " +
      "business type: **Alquiler** requires `rentPrice` + `rentTimeUnitId` and forbids `sellPrice`; " +
      "**Venta** requires `sellPrice` and forbids the rent fields AND `replacementPrice` — with " +
      "variation `options` the price becomes an OPTIONAL default each variant inherits " +
      "(`rentTimeUnitId` stays required for Alquiler) (the " +
      "as-new value billed for a lost/damaged RENTAL — a sold item is consumed, nothing to " +
      "replace; optional for Alquiler). `images` reference R2 keys previously " +
      "minted by `/products/images/upload-url` (the files must already be uploaded); the public URL " +
      "is derived server-side from each key. **Variations**: `options` + `variants` (both empty or " +
      "both present; every `id` anywhere in the body is FORBIDDEN on create — `400` " +
      "`idsForbiddenOnCreate`). Limits: 3 options, 20 values per option, 60 variants, 6 photos per " +
      "value, 10 showcase photos, 150 photos in total; image keys unique across the whole body.",
    properties: {
      name: { type: "string", minLength: 5, maxLength: 255, example: "Mesa redonda" },
      description: { type: "string", nullable: true, minLength: 5, maxLength: 500, example: "Mesa para 8 personas" },
      businessTypeId: { type: "integer", description: "1 = Alquiler, 2 = Venta.", example: 1 },
      categoryId: { type: "integer", example: 1 },
      currencyId: { type: "integer", example: 1 },
      quantity: {
        type: "integer",
        minimum: 0,
        maximum: 5000,
        description:
          "REQUIRED when `options` is empty or `sharedStock` is true (the ONE pool every variant " +
          "draws from); FORBIDDEN when options exist with per-variant stock (`400` " +
          "`quantityWithVariants`) — each variant carries its own stock, and the product row stores 0.",
        example: 40,
      },
      sharedStock: {
        type: "boolean",
        default: false,
        description:
          "The STOCK MODE of a product with options: true = its variants are configurations of the " +
          "SAME units (an arrangement with or without an add-on) and share the product's `quantity`. " +
          "`true` without options is `400` `sharedStockWithoutVariants`; non-boolean `invalidSharedStock`.",
        example: false,
      },
      options: {
        type: "array",
        maxItems: 3,
        description: "Variation axes, in order; empty or absent = a product without variations.",
        items: schemaRef("ProductOptionRequest"),
      },
      variants: {
        type: "array",
        maxItems: 60,
        description: "The offered combinations — at least one when options exist, none otherwise.",
        items: schemaRef("ProductVariantRequest"),
      },
      rentPrice: {
        type: "number",
        nullable: true,
        minimum: 0,
        description: "Alquiler only (forbidden for Venta). Required without options; with options an optional DEFAULT.",
        example: 75,
      },
      rentTimeUnitId: { type: "integer", nullable: true, description: "Required for Alquiler; forbidden for Venta.", example: 2 },
      replacementPrice: { type: "number", nullable: true, minimum: 0, example: 900 },
      securityDeposit: {
        type: "number",
        nullable: true,
        minimum: 0,
        description:
          "Refundable deposit per unit — optional for Alquiler, forbidden for Venta, and never above " +
          "`replacementPrice` when both are set.",
        example: 300,
      },
      sellPrice: {
        type: "number",
        nullable: true,
        minimum: 0,
        description: "Venta only (forbidden for Alquiler). Required without options; with options an optional DEFAULT.",
        example: null,
      },
      productDetails: {
        type: "array",
        description:
          "Optional specs created with the product — at most ONE per detail type (a duplicate " +
          "`detailTypeId` is a 400), which also caps the list at the number of active types.",
        items: {
          type: "object",
          required: ["detailTypeId", "detail"],
          properties: {
            detailTypeId: { type: "integer", example: 1 },
            detail: { type: "string", minLength: 5, maxLength: 255, example: "Blanco" },
          },
        },
      },
      images: {
        type: "array",
        maxItems: 10,
        description:
          "Optional SHOWCASE gallery (max 10; value photos travel inside `options`). Array order = " +
          "`sortOrder`. At most ONE image may set " +
          "`isPrimary: true`; when none does, the FIRST image becomes the primary.",
        items: {
          type: "object",
          required: ["key"],
          properties: {
            key: {
              type: "string",
              description: "R2 object key minted by `/products/images/upload-url`.",
              example: "products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.webp",
            },
            isPrimary: { type: "boolean", example: true },
          },
        },
      },
    },
  },
  UpdateProductRequest: {
    type: "object",
    required: ["businessTypeId", "categoryId", "currencyId", "name"],
    description:
      "**Body limit 100kb** (like `POST /products`). " +
      "The product's FULL desired state (declarative, never a partial patch — the RECONCILE " +
      "design): the same scalar rules as create (incl. the conditional price rule), plus the FINAL " +
      "details and gallery lists. `productDetails` rows with an `id` keep/update one of the " +
      "product's existing details, rows without create one, and existing rows absent from the list " +
      "are deleted. `images` slots carry exactly ONE of `id` (a kept photo of this product) or " +
      "`key` (a new upload minted by `/products/images/upload-url`); array order = `sortOrder`, at " +
      "most one `isPrimary` (default: the first); existing photos absent from the list are deleted " +
      "— DB row and R2 object (across EVERY set: the showcase and each value's). **Variations** are " +
      "reconciled the same way: kept option/value/variant ids update, id-less entries are created, " +
      "absent ones are removed — a removed variant an order line references is RETIRED (tombstoned, " +
      "reported in `variantOutcome.retired`), else hard-deleted. A value id must stay under its " +
      "option; a variant id must be an ACTIVE variant of this product. Removing a variant that " +
      "open/future orders HOLD is `409` `variantInUse`; adding the first options, removing all of " +
      "them, or flipping `sharedStock` while open/future orders hold the current pool is `409` " +
      "`stockModeInUse`.",
    properties: {
      name: { type: "string", minLength: 5, maxLength: 255, example: "Mesa redonda" },
      description: { type: "string", nullable: true, minLength: 5, maxLength: 500, example: "Mesa para 8 personas" },
      businessTypeId: { type: "integer", description: "1 = Alquiler, 2 = Venta.", example: 1 },
      categoryId: { type: "integer", example: 1 },
      currencyId: { type: "integer", example: 1 },
      quantity: {
        type: "integer",
        minimum: 0,
        maximum: 5000,
        description:
          "REQUIRED when `options` is empty or `sharedStock` is true; FORBIDDEN when options exist " +
          "with per-variant stock (`400` `quantityWithVariants`).",
        example: 40,
      },
      sharedStock: {
        type: "boolean",
        default: false,
        description: "The stock mode — as in `CreateProductRequest`. Flipping it while orders hold the pool is `409` `stockModeInUse`.",
        example: false,
      },
      options: {
        type: "array",
        maxItems: 3,
        description: "The FINAL variation axes, in order; empty = no variations.",
        items: schemaRef("ProductOptionRequest"),
      },
      variants: {
        type: "array",
        maxItems: 60,
        description: "The FINAL offered combinations — at least one when options exist, none otherwise.",
        items: schemaRef("ProductVariantRequest"),
      },
      rentPrice: {
        type: "number",
        nullable: true,
        minimum: 0,
        description: "Alquiler only (forbidden for Venta). Required without options; with options an optional DEFAULT.",
        example: 75,
      },
      rentTimeUnitId: { type: "integer", nullable: true, description: "Required for Alquiler; forbidden for Venta.", example: 2 },
      replacementPrice: { type: "number", nullable: true, minimum: 0, example: 900 },
      securityDeposit: {
        type: "number",
        nullable: true,
        minimum: 0,
        description:
          "Refundable deposit per unit — optional for Alquiler, forbidden for Venta, and never above " +
          "`replacementPrice` when both are set.",
        example: 300,
      },
      sellPrice: {
        type: "number",
        nullable: true,
        minimum: 0,
        description: "Venta only (forbidden for Alquiler). Required without options; with options an optional DEFAULT.",
        example: null,
      },
      productDetails: {
        type: "array",
        description:
          "The FINAL detail list — at most ONE row per detail type. `id` present = keep/update " +
          "that existing row; absent = create. Existing rows missing from the list are deleted.",
        items: {
          type: "object",
          required: ["detailTypeId", "detail"],
          properties: {
            id: { type: "integer", description: "An existing detail row of THIS product.", example: 12 },
            detailTypeId: { type: "integer", example: 1 },
            detail: { type: "string", minLength: 5, maxLength: 255, example: "Blanco" },
          },
        },
      },
      images: {
        type: "array",
        maxItems: 10,
        description:
          "The FINAL SHOWCASE gallery in display order (array order = `sortOrder`). Each slot carries " +
          "exactly ONE of `id`/`key`. At most ONE slot may set `isPrimary: true`; when none does, " +
          "the FIRST becomes the primary.",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", description: "A kept photo of this product.", example: 1 },
            key: {
              type: "string",
              description: "A NEW photo's R2 key, minted by `/products/images/upload-url`.",
              example: "products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.webp",
            },
            isPrimary: { type: "boolean", example: true },
          },
        },
      },
    },
  },
  CreateProductImageUploadsRequest: {
    type: "object",
    required: ["files"],
    description:
      "Requests presigned R2 PUT URLs for product photo uploads — every set at once, showcase and " +
      "option values (1–150 per call, the per-product photo total — the body stays inside the " +
      "global 10kb). Each file's " +
      "content type must be a whitelisted image type and its size within the 5 MB cap — both are " +
      "bound INTO the signature, so a minted URL only works for exactly that file.",
    properties: {
      files: {
        type: "array",
        minItems: 1,
        maxItems: 150,
        items: {
          type: "object",
          required: ["contentType", "contentLength"],
          properties: {
            contentType: {
              type: "string",
              enum: ["image/jpeg", "image/png", "image/webp", "image/avif"],
              example: "image/webp",
            },
            contentLength: {
              type: "integer",
              minimum: 1,
              maximum: 5242880,
              description: "Exact file size in bytes (≤ 5 MB).",
              example: 245760,
            },
          },
        },
      },
    },
  },
  ProductImageUploads: {
    type: "object",
    description:
      "The minted presigned uploads, in the same order as the requested files. PUT each file to its " +
      "`uploadUrl` (with the exact content type + length), then reference `key` in `POST /products`.",
    properties: {
      uploads: {
        type: "array",
        items: {
          type: "object",
          properties: {
            uploadUrl: {
              type: "string",
              format: "uri",
              description: "Short-lived (5 min) presigned PUT URL — upload the file bytes here.",
              example:
                "https://account.r2.cloudflarestorage.com/bucket/products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.webp?X-Amz-Signature=abc123",
            },
            key: {
              type: "string",
              description: "Object key to reference in the product create body.",
              example: "products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.webp",
            },
            publicUrl: {
              type: "string",
              format: "uri",
              description: "Public read URL the image will be served from once uploaded.",
              example: "https://cdn.example.com/products/3f9d2c1a-8b4e-4f6a-9c2d-1e5b7a9d3c0f.webp",
            },
          },
        },
      },
    },
  },
  ProductArrangement: {
    type: "object",
    description:
      "The ACTIVE catalog in its display order (`display_order` ascending, then newest first) — a " +
      "card's worth per product for the arrangement screen.",
    required: ["products"],
    properties: {
      products: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "name", "category", "businessType", "placed"],
          properties: {
            id: { type: "integer", example: 7 },
            name: { type: "string", example: "Mesa redonda" },
            category: { type: "string", example: "Mesas" },
            businessType: { type: "string", example: "Alquiler" },
            imageUrl: {
              type: "string",
              format: "uri",
              description:
                "The product's cover (`coverImageUrl`): the showcase primary (else its first), else " +
                "the default variant's value photo; absent when there is none.",
              example: "https://cdn.example.com/products/7/hero.webp",
            },
            placed: {
              type: "boolean",
              description:
                "`false` while the product was never arranged (`display_order` 0) — it currently " +
                "leads the grid.",
              example: true,
            },
          },
        },
      },
    },
  },
  UpdateProductDisplayOrderRequest: {
    type: "object",
    description:
      "The FULL ordered list of active product ids (declarative: the list IS the order). Distinct " +
      "positive integers, 1–1000 of them.",
    required: ["productIds"],
    properties: {
      productIds: {
        type: "array",
        minItems: 1,
        maxItems: 1000,
        uniqueItems: true,
        items: { type: "integer", minimum: 1 },
        example: [7, 3, 12],
      },
    },
  },
};

// ── Response helpers ──────────────────────────────────────────────────────────────────────────────

/** A localized JSON body carrying only a message (message-only success or any error). */
const messageBody = (message: string, status: number): OpenAPIV3.MediaTypeObject => ({
  schema: schemaRef("ErrorResponse"),
  example: { message, status, subCode: 0 },
});

/** A success envelope carrying a typed `data` payload. */
export const dataResponse = (
  description: string,
  dataSchemaName: string,
  example: unknown,
  message = "OK",
  status = 200,
): Response => ({
  description,
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["message", "status"],
        properties: {
          data: schemaRef(dataSchemaName),
          message: { type: "string" },
          status: { type: "integer" },
          subCode: { type: "integer", default: 0 },
        },
      },
      example: { data: example, message, status, subCode: 0 },
    },
  },
});

/** A message-only success envelope (`data` is omitted from the JSON when undefined). */
export const messageResponse = (
  description: string,
  message: string,
  status = 200,
): Response => ({
  description,
  content: { "application/json": { ...messageBody(message, status) } },
});

/** An application-level error (`ErrorResponse` shape) with a specific localized message. */
export const errorResponse = (
  description: string,
  status: number,
  message: string,
): Response => ({
  description,
  content: { "application/json": { ...messageBody(message, status) } },
});

// ── Reusable named responses (referenced from paths) ──────────────────────────────────────────────

export const responses: Record<string, Response> = {
  TooManyRequests: {
    description:
      "Rate limit exceeded. Auth endpoints allow 10 req/min per IP (plus a per-email 5-per-15-min " +
      "login guard and MFA lockout); `/auth/refresh` allows 5/min; public endpoints 30/min. The " +
      "body is the limiter's plain-text message; `RateLimit-*` headers describe the window.",
    content: {
      "text/plain": {
        schema: { type: "string" },
        example: "Too many authentication requests, please try again later.",
      },
    },
  },
  InternalServerError: {
    description: "Unexpected server error. The message is generic; details are logged server-side.",
    content: {
      "application/json": {
        schema: schemaRef("ErrorResponse"),
        example: { message: "Internal Server Error", status: 500, subCode: 0 },
      },
    },
  },
};
