// Catálogo de tags da Organização, só para o Gestor (Req. 8.1, 8.3, 8.4; a rota já fica atrás de
// <RequireRole role="gestor"> em router.tsx, e quem decide de verdade é a API).
//
// - Carrega `GET /api/tags` e mostra cada tag com a cor (o selo dos cards do quadro) e o nome da cor.
// - Nova tag e Editar (renomear e mudar a cor) abrem o mesmo diálogo (tag-form-dialog.tsx). Como os
//   visitantes guardam só o id da tag, o nome e a cor novos valem em todos eles (Req. 8.3).
// - Excluir pede confirmação: a API tira a tag de todos os visitantes e do catálogo (Req. 8.4).
// - Resultados aparecem no aviso da página (`role="status"` ou `role="alert"`), sem tirar o foco do lugar.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../api-client';
import { IconAlert } from '../components/icons';
import { PageHeader } from '../components/page-header';
import { PageLoading } from '../components/page-loading';
import { TagFormDialog } from '../components/tags/tag-form-dialog';
import { TagList } from '../components/tags/tag-list';
import { parseTagList, sortTags, tagPath, upsertTag, type Tag } from '../components/tags/tag-types';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { makeNotice, PageNotice, type Notice } from '../components/users/page-notice';

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; tags: Tag[] };

type DialogState = { kind: 'create' } | { kind: 'edit' | 'delete'; tag: Tag } | null;

export default function TagsPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Só a resposta do pedido mais recente vale (StrictMode monta duas vezes).
  const generation = useRef(0);

  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const tags = parseTagList(await api.get<unknown>('/api/tags'));
      if (current === generation.current) setState({ status: 'ready', tags: sortTags(tags) });
    } catch (error) {
      if (current === generation.current) setState({ status: 'error', message: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);

  const updateTags = (change: (tags: Tag[]) => Tag[]) => {
    setState((s) => (s.status === 'ready' ? { status: 'ready', tags: change(s.tags) } : s));
  };

  const retry = async () => {
    setRetrying(true);
    setState({ status: 'loading' });
    await load();
    setRetrying(false);
  };

  const open = (next: DialogState) => {
    setNotice(null);
    setDialog(next);
  };
  const closeDialog = () => setDialog(null);

  const remove = async (tag: Tag) => {
    await api.delete(tagPath(tag.id));
    updateTags((tags) => tags.filter((t) => t.id !== tag.id));
    setNotice(makeNotice('success', `Tag excluída: ${tag.name}.`));
  };

  return (
    <>
      <PageHeader
        title="Tags"
        description="Catálogo de tags da organização, para etiquetar e filtrar visitantes."
        actions={state.status === 'ready' ? <Button onClick={() => open({ kind: 'create' })}>Nova tag</Button> : undefined}
      />
      <PageNotice notice={notice} onDismiss={() => setNotice(null)} />

      {state.status === 'loading' ? <PageLoading /> : null}
      {state.status === 'error' ? (
        <div role="alert" className="mt-6 rounded-lg border p-6 text-center">
          <IconAlert className="mx-auto size-6 text-destructive" />
          <p className="mt-2 font-medium">Não foi possível carregar as tags</p>
          <p className="mt-1 text-sm text-muted-foreground">{state.message}</p>
          <Button className="mt-4" variant="outline" onClick={() => void retry()} isLoading={retrying}>
            Tentar de novo
          </Button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        state.tags.length === 0 ? (
          <p className="mt-6 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            Nenhuma tag ainda. Crie a primeira para etiquetar os visitantes.
          </p>
        ) : (
          <TagList
            tags={state.tags}
            onEdit={(tag) => open({ kind: 'edit', tag })}
            onDelete={(tag) => open({ kind: 'delete', tag })}
          />
        )
      ) : null}

      {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
        <TagFormDialog
          tag={dialog.kind === 'edit' ? dialog.tag : null}
          onClose={closeDialog}
          onSaved={(tag) => {
            const created = dialog.kind === 'create';
            closeDialog();
            updateTags((tags) => upsertTag(tags, tag));
            setNotice(makeNotice('success', created ? `Tag criada: ${tag.name}.` : `Tag salva: ${tag.name}.`));
          }}
        />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={(isOpen) => {
          if (!isOpen) closeDialog();
        }}
        title={dialog?.kind === 'delete' ? `Excluir a tag "${dialog.tag.name}"?` : ''}
        description="A tag será removida de todos os visitantes e do catálogo. Esta ação não pode ser desfeita."
        confirmLabel="Excluir"
        isDestructive
        onConfirm={() => (dialog?.kind === 'delete' ? remove(dialog.tag) : undefined)}
      />
    </>
  );
}
