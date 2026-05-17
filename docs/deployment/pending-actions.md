# Deployment Pending Actions

## Active

### Shipment awaiting pickup status migration

Required after deploying this API commit to any environment with shipment data.

Runbook:
docs/deployment/runbooks/shipment-awaiting-pickup-status.md

Required per environment:
- run dry-run
- execute if created rows exist
- run dry-run again and confirm created=0 and matched=0

### Shipment ready-for-collection status migration

Required after deploying this API commit to any environment with shipment data.

Runbook:
docs/deployment/runbooks/shipment-ready-for-collection-status.md

Required per environment:
- run dry-run
- execute if ready_for_pickup rows exist
- run dry-run again and confirm ready_for_pickup=0 and matched=0
