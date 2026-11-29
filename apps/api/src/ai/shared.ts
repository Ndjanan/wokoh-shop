/**
 * Point d'import UNIQUE vers les contrats partagés (packages/shared, propriété d'IA-1).
 * À VÉRIFIER : le nom du package (ici « @template/shared »). S'il est différent dans le dépôt,
 * corriger uniquement les deux lignes ci-dessous — aucun autre fichier de ai/ n'importe les contrats directement.
 */
export type { AiTask, GenerateRequest, GenerateResult, ImageDescription, AiService } from '@template/shared';
export { AiUnavailableError } from '@template/shared';
