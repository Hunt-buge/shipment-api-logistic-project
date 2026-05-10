> **Historical note — superseded.** This partner implementation plan has been folded into [`partners.md`](../../architecture/partners.md), which is the canonical current contract for partners, the generic `/partners` API, and operator-admin partner-account linking. Code and tests remain authoritative.

# Partner Implementation Plan

## 1. Module Structure

Create a new backend module:

```text
src/modules/partners/
  partners.model.js
  partners.repository.js
  partners.service.js
  partners.controller.js
  partners.validation.js
  partners.routes.js
```

Register the module in:

```text
src/app.js
```

Mount the routes at:

```text
/partners
```

Follow the existing module structure used by contacts:

```text
model
repository
service
controller
validation
routes
```

Use the existing route middleware pattern:

```text
authMiddleware
requireAccountContext
requireAccountRoles(['admin', 'operations'])
validateRequest
```

Do not add partner-specific middleware.

## 2. Model Definition

Create:

```text
src/modules/partners/partners.model.js
```

Use final v1 fields only:

```text
id
account_id
name
phone_number
city_id
linked_account_id
is_active
is_deleted
created_by
created_at
updated_at
```

Define fields:

```text
account_id
- ObjectId
- ref accounts
- required
- immutable
```

```text
name
- String
- required
- trim
```

```text
phone_number
- String
- optional
- trim
- stored normalized when present
- raw/unformatted values are never persisted
- omitted when absent
- no normalized_phone_number companion field
```

```text
city_id
- ObjectId
- optional
- default null
```

```text
linked_account_id
- ObjectId
- ref accounts
- optional
- default null
```

```text
is_active
- Boolean
- required
- default true
```

```text
is_deleted
- Boolean
- required
- default false
```

```text
created_by
- ObjectId
- ref users
- required
- immutable
```

```text
created_at / updated_at
- use Mongoose timestamps
- createdAt: created_at
- updatedAt: updated_at
```

Declare indexes:

```text
(account_id, phone_number)
- unique
- partialFilterExpression: { phone_number: { $type: 'string' } }
```

Keep soft-deleted rows inside this unique index. Do not exclude soft-deleted rows from the phone uniqueness scope.

Declare list/filter indexes:

```text
(account_id, is_deleted, is_active, name)
```

```text
(account_id, linked_account_id)
- partialFilterExpression: { linked_account_id: { $type: 'objectId' } }
```

Do not add:

```text
normalized_name
normalized_phone_number
name uniqueness
partner_type
relationship_roles
external_id
updated_by_user_id
global partner identity fields
network relationship fields
```

Phone is the only uniqueness anchor.

## 3. Repository Layer

Create:

```text
src/modules/partners/partners.repository.js
```

Implement:

```text
createPartner(data, options = {})
findById(id, options = {})
findByAccountAndPhone({ account_id, phone_number }, options = {})
findActiveByAccount({ account_id, phone_number, name, city_id, linked_account_id, include_inactive }, options = {})
updateById(id, update, options = {})
```

Match contacts repository behavior:

```text
create uses Model.create([data], { session }) and returns first created document
read methods accept options.session
updateById accepts plain update or Mongo operator update
updateById uses returnDocument: 'after'
updateById uses runValidators: true
```

List query behavior:

```text
account_id is required
is_deleted = false always
is_active = true by default
include_inactive = true removes only the is_active filter
phone_number exact match when provided
name case-insensitive escaped regex when provided
city_id exact match when provided
linked_account_id exact match when provided
sort by name ascending
```

## 4. Validation Layer

Create:

```text
src/modules/partners/partners.validation.js
```

Export:

```text
createPartnerValidation
listPartnersValidation
updatePartnerValidation
partnerIdValidation
```

Allowed update fields:

```text
name
phone_number
city_id
linked_account_id
is_active
```

Create validation:

```text
name
- required
- trim
- not empty
```

```text
phone_number
- optional
- nullable
- normalize when present
- validate with existing phone utility when present
```

```text
city_id
- optional
- nullable
- MongoId-valid only
```

Reject client-provided fields on create:

```text
account_id
linked_account_id
is_active
is_deleted
created_by
```

Update validation:

```text
body
- must be an object
- reject unsupported fields
```

```text
name
- optional
- trim
- not empty
```

```text
phone_number
- optional
- nullable
- normalize when present
- validate when present
- null clears phone_number
```

```text
city_id
- optional
- nullable
- MongoId-valid only
- null clears city_id
```

```text
linked_account_id
- optional
- nullable
- MongoId-valid when present
- null clears linked_account_id
```

```text
is_active
- optional
- boolean
```

List validation:

```text
phone
- optional
- normalize and validate when present
```

```text
name
- optional string
```

```text
city_id
- optional MongoId
```

```text
linked_account_id
- optional MongoId
```

```text
include_inactive
- optional
- allowed values: true, false
```

ID validation:

```text
param('id').isMongoId()
```

Do not add service-level city existence validation.

Do not add `partner_city_invalid` service behavior.

## 5. Service Layer

Create:

```text
src/modules/partners/partners.service.js
```

Implement:

```text
createPartner
listPartners
getPartnerById
updatePartner
deletePartner
```

Reuse existing contacts patterns for:

```text
phone normalization
duplicate phone checks
duplicate key mapping
soft delete
account ownership checks
not_found behavior for records outside account scope
```

Use existing account lookup behavior for validating `linked_account_id`.

Do not validate `city_id` existence in the service.

### createPartner

Input:

```text
account_id
name
phone_number
city_id
created_by
```

Rules:

```text
account_id required
created_by required
name required
phone_number optional
city_id MongoId validation handled by validation layer
```

Phone persistence:

```text
if phone_number is provided:
  normalize phone_number
  validate normalized phone_number
  persist normalized phone_number only
```

Do not persist raw or unformatted phone values.

Restore behavior:

```text
if phone_number is provided:
  find existing partner by account_id + normalized phone_number
```

```text
if active partner exists with same account_id + normalized phone_number:
  throw partner_duplicate_phone
```

```text
if soft-deleted partner exists with same account_id + normalized phone_number:
  restore that partner
  do not create a new row
```

Restore only by:

```text
account_id + normalized phone_number
```

Do not restore by name.

If no phone is provided:

```text
create a new partner
```

Create data:

```text
account_id
name
phone_number when provided, normalized only
city_id when provided
created_by
is_active true
is_deleted false
```

Duplicate key mapping:

```text
E11000 on account_id + phone_number -> partner_duplicate_phone
```

### Restore Audit Behavior

On restore:

```text
do not overwrite created_by
keep original created_by
do not change account_id
do not change _id
```

Only update mutable partner fields:

```text
name
phone_number
city_id
linked_account_id
is_active
is_deleted
updated_at
```

Restore must set:

```text
is_deleted = false
is_active = true
phone_number = normalized phone_number
```

### listPartners

Input:

```text
account_id
phone
name
city_id
linked_account_id
include_inactive
```

Default filter:

```text
account_id
is_deleted = false
is_active = true
```

When `include_inactive = true`, use:

```text
account_id
is_deleted = false
```

Still exclude deleted records.

Apply filters:

```text
phone -> normalized exact match
name -> case-insensitive contains match
city_id -> exact match
linked_account_id -> exact match
```

Sort:

```text
name ascending
```

### getPartnerById

Rules:

```text
find by id
return partner_not_found when missing
return partner_not_found when is_deleted true
return partner_not_found when account_id differs from active account
```

### updatePartner

Use `PATCH /partners/:id` for all updates, including:

```text
setting linked_account_id
clearing linked_account_id with null
setting phone_number
clearing phone_number with null
setting city_id
clearing city_id with null
setting is_active
updating name
```

Rules:

```text
find existing partner
enforce account ownership
reject deleted partner as partner_not_found
process only allowed fields
return existing partner when no effective update exists
```

Phone update:

```text
undefined -> no change
null -> unset phone_number
string -> normalize and validate
changed string -> persist normalized phone_number only
changed string -> check same-account duplicate phone
duplicate partner -> partner_duplicate_phone
```

Do not persist raw or unformatted phone values.

Linked account update:

```text
undefined -> no change
null -> set linked_account_id null
MongoId -> verify account exists using existing account lookup pattern
missing account -> partner_linked_account_invalid
```

City update:

```text
undefined -> no change
null -> set city_id null
MongoId -> set city_id
```

No destination existence lookup for `city_id`.

### deletePartner

Rules:

```text
find existing partner
enforce account ownership
reject deleted partner as partner_not_found
set is_deleted true
```

Do not hard delete.

## 6. Controller Layer

Create:

```text
src/modules/partners/partners.controller.js
```

Implement:

```text
createPartner
listPartners
getPartnerById
updatePartner
deletePartner
```

Format response data with final v1 fields only:

```text
id
account_id
name
phone_number
city_id
linked_account_id
is_active
is_deleted
created_by
created_at
updated_at
```

Use account scope from:

```text
req.account._id
```

Use creator from:

```text
req.user.user_id
```

Error status mapping:

```text
partner_not_found -> 404
partner_duplicate_phone -> 409
partner_linked_account_invalid -> 400
partner_phone_invalid -> 400
partner_payload_invalid -> 400
partner_update_field_not_allowed -> 400
```

Success message keys:

```text
success.partner_created
success.partners_fetched
success.partner_fetched
success.partner_updated
success.partner_deleted
```

Validation message keys:

```text
validation.partner_not_found
validation.partner_id_invalid
validation.partner_name_required
validation.partner_phone_invalid
validation.partner_duplicate_phone
validation.partner_payload_invalid
validation.partner_update_field_not_allowed
validation.partner_linked_account_invalid
```

## 7. Routes

Create:

```text
src/modules/partners/partners.routes.js
```

Routes:

```text
POST /partners
GET /partners
GET /partners/:id
PATCH /partners/:id
DELETE /partners/:id
```

Middleware on every route:

```text
authMiddleware
requireAccountContext
requireAccountRoles(['admin', 'operations'])
validation chain
validateRequest
controller
```

Route mapping:

```text
POST /partners -> createPartnerValidation -> createPartner
GET /partners -> listPartnersValidation -> listPartners
GET /partners/:id -> partnerIdValidation -> getPartnerById
PATCH /partners/:id -> partnerIdValidation + updatePartnerValidation -> updatePartner
DELETE /partners/:id -> partnerIdValidation -> deletePartner
```

Do not add:

```text
POST /partners/:id/link-account
POST /partners/:id/unlink-account
```

Use `PATCH /partners/:id` for setting and clearing `linked_account_id`.

## 8. Authorization

Use existing middleware only:

```text
authMiddleware
requireAccountContext
requireAccountRoles(['admin', 'operations'])
```

Account ownership rules:

```text
client never supplies account_id
service always receives account_id from req.account._id
partner reads are scoped to active account
partner writes are scoped to active account
records outside active account return partner_not_found
```

Do not introduce:

```text
partner-specific auth middleware
linked-account permissions
network authorization
cross-account visibility
```

## 9. Database Migration / Rollout

Create new collection through Mongoose model:

```text
partners
```

No migration of existing data.

No backfill.

No changes to contacts.

No changes to shipments.

No changes to accounts.

Indexes created from model:

```text
(account_id, phone_number) unique partial when phone_number exists
(account_id, is_deleted, is_active, name)
(account_id, linked_account_id) partial when linked_account_id exists
```

The phone index intentionally includes soft-deleted rows.

Same account + same normalized phone restores the soft-deleted partner instead of creating a new row.

Rollout order:

```text
message keys
model
repository
service
validation
controller
routes
app mount
tests
```

## 10. Tests

Add:

```text
tests/partners.model.test.js
tests/partners.service.test.js
tests/partners.endpoint-spec.test.js
```

Model tests:

```text
declares final v1 fields
declares phone_number field
does not declare normalized_phone_number
does not declare normalized_name
declares account-scoped unique partial phone index
declares phone index without excluding soft-deleted rows
declares created_by
declares timestamps created_at and updated_at
does not declare name uniqueness
```

Service tests:

```text
createPartner creates without phone_number
createPartner normalizes phone_number when present
createPartner never persists raw/unformatted phone values
createPartner rejects invalid phone_number
createPartner rejects active duplicate phone in same account
createPartner restores soft-deleted partner only by same account_id + normalized phone_number
createPartner restores without overwriting created_by
createPartner updates only mutable partner fields during restore
createPartner creates a new partner when no phone_number is provided
createPartner does not restore by name
createPartner maps duplicate key phone index to partner_duplicate_phone

listPartners defaults to is_deleted false and is_active true
listPartners with include_inactive true still excludes is_deleted true
listPartners normalizes phone query
listPartners filters by name
listPartners filters by city_id
listPartners filters by linked_account_id

updatePartner updates name
updatePartner sets phone_number as normalized only
updatePartner never persists raw/unformatted phone values
updatePartner clears phone_number with null
updatePartner rejects duplicate phone_number
updatePartner sets city_id without existence lookup
updatePartner clears city_id with null
updatePartner sets linked_account_id after account existence validation
updatePartner clears linked_account_id with null
updatePartner sets is_active
updatePartner rejects unsupported fields
updatePartner returns partner_not_found outside account scope

deletePartner soft deletes
deletePartner returns partner_not_found outside account scope
```

Endpoint tests:

```text
400 when account context is missing
403 when role is not admin or operations
operations role can list partners

POST /partners returns 201
POST /partners forwards account_id from req.account._id
POST /partners forwards created_by from req.user.user_id
POST /partners rejects invalid phone
POST /partners returns 409 for partner_duplicate_phone

GET /partners returns active non-deleted partners by default
GET /partners forwards include_inactive
GET /partners forwards phone
GET /partners forwards name
GET /partners forwards city_id
GET /partners forwards linked_account_id

GET /partners/:id returns partner in active account
GET /partners/:id returns 404 for partner_not_found

PATCH /partners/:id updates partner
PATCH /partners/:id sets linked_account_id
PATCH /partners/:id clears linked_account_id with null
PATCH /partners/:id rejects unsupported fields
PATCH /partners/:id returns 409 for partner_duplicate_phone
PATCH /partners/:id returns 404 for partner_not_found

DELETE /partners/:id soft deletes partner
DELETE /partners/:id returns 404 for partner_not_found
```

Remove tests for:

```text
POST /partners/:id/link-account
POST /partners/:id/unlink-account
name duplicate blocking
city existence service errors
normalized_name
```

## 11. Message Keys

Add success keys:

```text
success.partner_created
success.partners_fetched
success.partner_fetched
success.partner_updated
success.partner_deleted
```

Add validation keys:

```text
validation.partner_not_found
validation.partner_id_invalid
validation.partner_name_required
validation.partner_phone_invalid
validation.partner_duplicate_phone
validation.partner_payload_invalid
validation.partner_update_field_not_allowed
validation.partner_linked_account_invalid
```

Add readable messages using the existing response message pattern.

Do not add:

```text
validation.partner_city_invalid
```

## 12. Non-Goals

Do not add:

```text
shipment fields
shipment lifecycle changes
contacts integration
contact duplication
partner type
relationship roles
network relationships
global partner identity
cross-account partner identity uniqueness
name uniqueness
duplicate-name blocking
normalized_name
separate link endpoint
separate unlink endpoint
```

## 13. Execution Order

1. Add message keys and readable messages.
2. Add `src/modules/partners/partners.model.js`.
3. Add `src/modules/partners/partners.repository.js`.
4. Add `src/modules/partners/partners.service.js`.
5. Add `src/modules/partners/partners.validation.js`.
6. Add `src/modules/partners/partners.controller.js`.
7. Add `src/modules/partners/partners.routes.js`.
8. Register `/partners` in `src/app.js`.
9. Add `tests/partners.model.test.js`.
10. Add `tests/partners.service.test.js`.
11. Add `tests/partners.endpoint-spec.test.js`.
12. Run targeted partner tests.
13. Run contacts/account regression tests.
14. Run the full backend test suite.
