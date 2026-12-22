// Tipos de domínio compartilhados pela API, pelo portal e pela migração.
// Os valores literais seguem os CHECKs do DDL (ver design.md, Data Models).

/** Tipo_de_Etapa: em andamento, concluído (integrado) ou encerrado (desistiu). */
export type StageKind = 'open' | 'done' | 'dropped';

/** Status_de_Movimentação gravado em `visitor_events.movement_status`. */
export type MovementStatus = 'avancou' | 'retrocedeu' | 'concluiu' | 'encerrou';

/** Canal de um Registro_de_Contato. */
export type NoteChannel = 'whatsapp' | 'ligacao' | 'presencial' | 'outro';

export type VisitorEventType = 'created' | 'moved' | 'edited' | 'responsible_changed' | 'note_edited';

export type EventOrigin = 'manual' | 'importacao' | 'migracao';

/** Anotação de um Visitante (tabela `notes`). */
export type Note = {
  id: string;
  visitorId: string;
  authorId: string | null;
  /** Nome do autor no momento do registro; continua mesmo se o usuário for removido. */
  authorName: string;
  body: string;
  isContact: boolean;
  channel: NoteChannel | null;
  /** Data original de criação; não muda quando a nota é editada. */
  createdAt: Date;
  editedAt: Date | null;
};

/** Evento_de_Histórico de um Visitante (tabela `visitor_events`). */
export type VisitorEvent = {
  id: string;
  visitorId: string;
  type: VisitorEventType;
  origin: EventOrigin;
  fromStageId: string | null;
  toStageId: string | null;
  fromStageName: string | null;
  toStageName: string | null;
  fromPosition: number | null;
  toPosition: number | null;
  toKind: StageKind | null;
  movementStatus: MovementStatus | null;
  fromStageEnteredAt: Date | null;
  fromResponsibleName: string | null;
  toResponsibleName: string | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: Date;
};
