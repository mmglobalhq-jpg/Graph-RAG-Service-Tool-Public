import { supabase } from "../supabase/client";

export const LINK_DISTANCE = 0.12;

export async function linkEntities(documentId: string): Promise<number> {
  // Fetch all entities from this document
  const { data: docEntities, error: fetchError } = await supabase
    .from("entities")
    .select("id, embedding")
    .contains("source_doc_ids", [documentId]);

  if (fetchError) throw new Error(`Failed to fetch entities for linking: ${fetchError.message}`);
  if (!docEntities || docEntities.length === 0) return 0;

  let edgesCreated = 0;

  for (const entity of docEntities) {
    if (!entity.embedding) continue;

    const { data: nearby, error: rpcError } = await supabase.rpc("find_nearby_entities", {
      query_embedding: entity.embedding,
      distance_threshold: LINK_DISTANCE,
      max_results: 20,
    });

    if (rpcError) {
      console.warn(`[linker] find_nearby_entities failed for entity ${entity.id}:`, rpcError.message);
      continue;
    }
    if (!nearby) continue;

    for (const neighbor of nearby as { id: string }[]) {
      if (neighbor.id === entity.id) continue;

      const { error: insertError } = await supabase.from("edges").insert({
        source_entity_id: entity.id,
        target_entity_id: neighbor.id,
        relationship_type: "semantically_related",
        weight: 1 - LINK_DISTANCE,
        source_doc_id: null,
      });

      // Ignore unique constraint violations — edge already exists
      const isDuplicateKey = insertError?.code === "23505" || insertError?.message.includes("duplicate");
      if (insertError && !isDuplicateKey) {
        console.warn("[linker] edge insert warning:", insertError.message);
      } else if (!insertError) {
        edgesCreated++;
      }
    }
  }

  return edgesCreated;
}
