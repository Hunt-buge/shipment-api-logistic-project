# Shipment V3 Current Response Shapes

> **Historical note.** This document is source material. For current shipment lifecycle truth, use [`shipment-lifecycle-architecture.md`](../../architecture/shipment-lifecycle-architecture.md); code and tests remain authoritative.

Date: May 2, 2026

This documents current response shapes only. Later V3 phases may change these shapes as projection/event APIs are introduced.

Scope: documentation only. This file captures the current shipment response shapes in the live `shanoo-api` controller after the V3 Phase 1 schema/account/person updates. It describes current API output shape; it does not define new behavior.

## 1. Full Shipment Response

Used by:

- create shipment
- get shipment by id
- assign shipment
- unassign shipment

```json
{
  "message_key": "success.shipment_created | success.shipment_fetched | success.shipment_assigned | success.shipment_unassigned",
  "message": "Readable message",
  "data": {
    "id": "shipment_id",
    "tracking_id": "tracking_id",
    "sender": {
      "name": "Sender Name",
      "phone": "+964...",
      "contact_id": "contact_id_or_null",
      "company_name": "Company name or null",
      "external_id": "external id or null"
    },
    "recipient": {
      "name": "Recipient Name",
      "phone": "+964...",
      "contact_id": "contact_id_or_null",
      "company_name": "Company name or null",
      "external_id": "external id or null"
    },
    "from_city_id": "destination_id",
    "from_city_name": "City name or null",
    "from_city_name_ar": "Arabic city name or null",
    "to_city_id": "destination_id",
    "to_city_name": "City name or null",
    "to_city_name_ar": "Arabic city name or null",
    "delivery_type": "pickup_location | to_address",
    "handover_method": "request_pickup | drop_off | null",
    "pickup_location_id": "location_id_or_null",
    "area": "area or null",
    "address": "address or null",
    "package_type_id": "package_type_id",
    "package_count": 1,
    "is_cod": true,
    "cod_amount": 10000,
    "unit_price": 1000,
    "total_amount": 11000,
    "fulfillment_type": "network | private",
    "origin_account_id": "account_id",
    "current_account_id": "account_id_or_null",
    "route_chain": {
      "hops": [
        {
          "index": 0,
          "account_id": "account_id",
          "status": "pending | active | completed | cancelled"
        }
      ]
    },
    "partner_id": "partner_id_or_null",
    "reference_number": "reference or null",
    "current_status": "created | awaiting_pickup | in_transit | ready_for_pickup | out_for_delivery | delivery_failed | delivered | returning | returned | cancelled",
    "current_holder": {
      "holder_type": "account | driver | location | partner | sender | recipient",
      "account_id": "account_id_or_null",
      "location_id": "location_id_or_null",
      "partner_id": "partner_id_or_null",
      "contact_id": "contact_id_or_null",
      "user_id": "user_id_or_null",
      "acquired_at": "ISO date"
    },
    "active_assignment": {
      "driver_user_id": "user_id",
      "account_id": "account_id",
      "assignment_type": "pickup | linehaul | delivery | return",
      "assigned_by": "user_id",
      "assigned_at": "ISO date"
    },
    "status_reason_code": "reason_or_null",
    "last_event_at": "ISO date or null",
    "created_by": "user_id",
    "created_at": "ISO date",
    "updated_at": "ISO date",
    "packages": [
      {
        "package_tracking_id": "package_tracking_id",
        "package_index": 1
      }
    ]
  }
}
```

Current details:

- `sender` and `recipient` are nested person snapshots.
- Phase 2A customer-account-created shipments will default `sender.name` from `account.location.contact_name`, `sender.phone` from `account.location.phone_number`, `sender.company_name` from `account.name`, and `sender.contact_id` to null.
- For Phase 2A, "primary location" means the customer account's single active/default location.
- Do not add `sender.customer_account_id`, `sender.location_id`, or `account.primary_contact` to the shipment response shape.
- Do not create or resolve a contact from the location contact for Phase 2A.
- Sender remains a shipment snapshot only and does not gain account authority.
- Multi-location sender selection is deferred.
- There is no top-level `sender_contact_id` or `recipient_contact_id` in this formatted response.
- There is no `owner_account_id`, `operator_account_id`, or `fulfillment_account_id` in this formatted response.
- `fulfillment_type` still exists as a shipment business mode field.
- `current_holder` may contain nullable fields that do not apply to its `holder_type`.
- `route_chain.hops[]` is the account-backed routing chain. Pending / active / completed hops grant route standing; cancelled hops grant nothing. The hop limit is backend product policy and is intentionally NOT exposed (no `route_chain.max_hops`).
- `partner_id` is a local/off-platform partner reference. It never grants Shanoo account standing.
- `planned_account_id` is retired — it does not appear in any shipment response.

## 2. List Shipments Response

Used by list shipments.

```json
{
  "message_key": "success.shipments_fetched",
  "message": "Readable message",
  "data": [
    {
      "id": "shipment_id",
      "tracking_id": "tracking_id",
      "package_count": 1,
      "current_status": "created | awaiting_pickup | in_transit | ready_for_pickup | out_for_delivery | delivery_failed | delivered | returning | returned | cancelled",
      "current_holder": {
        "holder_type": "account | driver | location | partner | sender | recipient",
        "account_id": "account_id_or_null",
        "location_id": "location_id_or_null",
        "partner_id": "partner_id_or_null",
        "contact_id": "contact_id_or_null",
        "user_id": "user_id_or_null",
        "acquired_at": "ISO date"
      },
      "active_assignment": {
        "driver_user_id": "user_id",
        "account_id": "account_id",
        "assignment_type": "pickup | linehaul | delivery | return",
        "assigned_by": "user_id",
        "assigned_at": "ISO date"
      },
      "fulfillment_type": "network | private",
      "origin_account_id": "account_id_or_null",
      "current_account_id": "account_id_or_null",
      "route_chain": {
        "hops": [
          {
            "index": 0,
            "account_id": "account_id",
            "status": "pending | active | completed | cancelled"
          }
        ]
      },
      "partner_id": "partner_id_or_null",
      "pickup_location_id": "location_id_or_null",
      "status_reason_code": "reason_or_null",
      "last_event_at": "ISO date or null",
      "from_city_id": "destination_id",
      "to_city_id": "destination_id",
      "created_at": "ISO date"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 100,
    "pages": 5
  }
}
```

The list response does not include sender/recipient snapshots.

## 3. Tracking Shipment View Response

Used by tracking-id view.

```json
{
  "message_key": "success.shipment_fetched",
  "message": "Readable message",
  "data": {
    "visibility": "base | context",
    "tracking_id": "tracking_id",
    "current_status": {
      "key": "shipment.status.created",
      "label": "Readable localized status"
    },
    "from_city": "City name or fallback",
    "to_city": "City name or fallback",
    "package_count": 1,
    "timeline": [
      {
        "key": "shipment.timeline.created",
        "label": "Readable localized timeline item",
        "active": true
      }
    ],
    "restriction_message": "Only present for base visibility",
    "read_only_reason": {
      "code": "reason_code",
      "message_key": "message.key",
      "message": "Readable message"
    },
    "context": {
      "recipient_name": "Recipient Name",
      "recipient_phone": "+964...",
      "delivery_address": "Area, address",
      "packages": [
        {
          "tracking_id": "package_tracking_id",
          "package_index": 1,
          "status": {
            "key": "shipment.package.status.created",
            "label": "Readable localized package status"
          }
        }
      ],
      "current_holder": {
        "holder_type": "account | driver | location | partner | sender | recipient",
        "label": "Readable holder label",
        "display_name": "Optional display name"
      },
      "handover_method": {
        "key": "shipment.handover_method.request_pickup",
        "label": "Readable localized handover method"
      },
      "delivery_type": {
        "key": "shipment.delivery_type.to_address",
        "label": "Readable localized delivery type"
      },
      "delivery_requirements": [
        {
          "key": "shipment.requirement.cod",
          "label": "Readable requirement"
        }
      ],
      "cod_amount": 10000
    }
  }
}
```

Notes:

- `context` appears only when the active account can see contextual shipment data.
- `restriction_message` appears only for base visibility.
- `delivery_type` is required for every shipment. `handover_method` is customer intake intent and may be omitted when null, such as on logistics-created shipments.
- For `current_holder.holder_type = partner`, `current_holder.display_name` is resolved from partner data when possible.
- If partner lookup fails or partner data is unavailable, the response degrades by omitting `current_holder.display_name`.
- This response is more public/read-oriented than the full internal shipment response.

## 4. Scanner Result Response

Scanner returns either an action envelope or a shipment view. In current Phase 1, scanner action behavior should be inert unless service code returns an action.

For partner holders, `current_holder.display_name` follows the same best-effort rule as tracking/detail: include when partner lookup succeeds, omit when it does not.

Shipment-view scanner result:

```json
{
  "message_key": "success.shipment_fetched",
  "message": "Readable message",
  "data": {
    "result_type": "shipment_view",
    "shipment_view": {
      "...": "same shape as tracking shipment view"
    }
  }
}
```

Action scanner result, if an action is returned:

```json
{
  "message_key": "success.shipment_fetched",
  "message": "Readable message",
  "data": {
    "result_type": "action",
    "action": {
      "type": "action_type",
      "label": "Readable label",
      "method": "HTTP method",
      "href": "endpoint"
    },
    "shipment": {
      "id": "shipment_id",
      "tracking_id": "tracking_id",
      "from_city": "City name or fallback",
      "to_city": "City name or fallback",
      "package_count": 1,
      "current_status": {
        "key": "shipment.status.created",
        "label": "Readable localized status"
      },
      "delivery_type": {
        "key": "shipment.delivery_type.to_address",
        "label": "Readable localized delivery type"
      },
      "handover_method": {
        "key": "shipment.handover_method.request_pickup",
        "label": "Readable localized handover method"
      },
      "recipient": {
        "name": "Recipient Name",
        "phone": "+964..."
      },
      "delivery_address": "Area, address",
      "current_holder": {
        "holder_type": "account | driver | location | partner | sender | recipient",
        "label": "Readable holder label",
        "display_name": "Optional display name"
      },
      "delivery_requirements": [
        {
          "key": "shipment.requirement.cod",
          "label": "Readable requirement"
        }
      ],
      "is_cod": true,
      "cod_amount": 10000,
      "packages": [
        {
          "tracking_id": "package_tracking_id",
          "package_index": 1,
          "status": {
            "key": "shipment.package.status.created",
            "label": "Readable status"
          }
        }
      ]
    }
  }
}
```
