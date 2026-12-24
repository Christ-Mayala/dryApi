/**
 * Schéma et mapping de synchronisation des notes/rappels Intel.
 */
const mongoose = require('mongoose');
const IntelNoteSchema = require('../../../dryApp/Trivida/features/note/model/intelNote.schema');
const syncController = require('../../../dryApp/Trivida/features/sync/controller/sync.controller');

const IntelNote = mongoose.model('TestIntelNote', IntelNoteSchema);

describe('Schéma intel_note', () => {
  it('conserve tous les champs synchronisés d’une note', () => {
    const remindAt = new Date('2027-01-05T08:00:00.000Z');
    const doc = new IntelNote({
      userId: '507f1f77bcf86cd799439011',
      localId: 12,
      kind: 'reminder',
      title: 'Payer le loyer',
      content: 'Avant le 5',
      remindAt,
      status: 'active',
    }).toObject();

    expect(doc.localId).toBe(12);
    expect(doc.kind).toBe('reminder');
    expect(doc.title).toBe('Payer le loyer');
    expect(doc.content).toBe('Avant le 5');
    expect(doc.remindAt.getTime()).toBe(remindAt.getTime());
    expect(doc.status).toBe('active');
    expect(doc.clientUpdatedAt).toBeNull();
  });

  it('applique les valeurs par défaut kind=note, status=active et rejette les champs inconnus', () => {
    const doc = new IntelNote({
      userId: '507f1f77bcf86cd799439011',
      title: 'Idée',
      champInconnu: 42,
    }).toObject();

    expect(doc.kind).toBe('note');
    expect(doc.status).toBe('active');
    expect('champInconnu' in doc).toBe(false);
  });

  it('refuse un kind ou un status hors enum', async () => {
    const invalidKind = new IntelNote({
      userId: '507f1f77bcf86cd799439011',
      title: 'Test',
      kind: 'autre',
    });
    await expect(invalidKind.validate()).rejects.toThrow();

    const invalidStatus = new IntelNote({
      userId: '507f1f77bcf86cd799439011',
      title: 'Test',
      status: 'deleted-hard',
    });
    await expect(invalidStatus.validate()).rejects.toThrow();
  });

  it('conserve l’horodatage client qui arbitre les conflits', () => {
    const doc = new IntelNote({
      userId: '507f1f77bcf86cd799439011',
      title: 'Conflit',
      clientUpdatedAt: 1790000000000,
    }).toObject();
    expect(doc.clientUpdatedAt).toBe(1790000000000);
  });

  it('est enregistré dans SCHEMA_MAP sous intel_note', () => {
    expect(syncController.SCHEMA_MAP.intel_note).toBeDefined();
    expect(syncController.SCHEMA_MAP.intel_note.modelName).toBe('TrividaIntelNote');
    expect(syncController.SCHEMA_MAP.intel_note.schema).toBe(IntelNoteSchema);
  });
});
