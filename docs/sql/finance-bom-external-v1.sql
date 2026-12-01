-- 1. Local material -> external identity (NULLs for an unmapped material).
SELECT material_id, system_id, client, external_material_no
FROM finance_external_material_v1
WHERE project_id = :project AND case_version_id = :version AND material_id = :material;

-- 2. External identity -> local material in this Case. Bind all three components as TEXT.
SELECT material_id
FROM finance_external_material_v1
WHERE project_id = :project AND case_version_id = :version
  AND system_id = :system AND client = :client AND external_material_no = :part;

-- 3. Local header revision -> positions in their applicable product/market/period scopes.
SELECT h.definition_id, h.revision_id, h.system_id, h.client, h.category, h.bom_no,
       h.alternative, h.plant, h.usage, h.external_version, h.valid_from, h.valid_to,
       p.position_id, p.slot, p.parent_material_id, p.child_material_id, p.base_yield,
       p.base_unit, p.quantity, p.unit, p.display_order, p.mode, p.child_revision_id,
       p.root_usage, p.product, p.market, p.period, p.external_node, p.mapped
FROM finance_external_header_v1 AS h
LEFT JOIN finance_external_position_v1 AS p USING (project_id, case_version_id, revision_id)
WHERE h.project_id = :project AND h.case_version_id = :version AND h.revision_id = :revision
ORDER BY p.root_usage, p.market, p.period, p.display_order, p.slot;
