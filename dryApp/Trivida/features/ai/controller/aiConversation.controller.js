const asyncHandler = require('express-async-handler');
const sendResponse = require('../../../../../dry/utils/http/response');
const { httpError } = require('../../../../../dry/utils/http/httpError');
const AIConversationSchema = require('../model/aiConversation.schema');

const getConversationModel = (req) => req.getModel('TrividaAIConversation', AIConversationSchema);
const isValidThreadId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

exports.listConversations = asyncHandler(async (req, res) => {
  const Conversation = getConversationModel(req);
  const rows = await Conversation.find({ userId: req.user._id })
    .sort({ updatedAt: -1 })
    .limit(100)
    .lean();

  const conversations = rows.map((row) => ({
    id: row.threadId,
    title: row.title,
    messages: row.messages,
    date: row.updatedAt?.toISOString?.() || new Date().toISOString(),
  }));
  return sendResponse(res, { conversations }, 'Conversations récupérées');
});

exports.saveConversation = asyncHandler(async (req, res) => {
  const { id, title, messages } = req.body || {};
  const threadId = String(id ?? '');
  if (!isValidThreadId(threadId)) throw httpError('Identifiant de conversation invalide', 400);
  if (!Array.isArray(messages) || messages.length > 200) {
    throw httpError('La conversation doit contenir au maximum 200 messages', 400);
  }

  const safeMessages = messages.map((message) => {
    if (!message || typeof message.text !== 'string' || message.text.length > 12000) {
      throw httpError('Un message est invalide ou trop long', 400);
    }
    return {
      id: String(message.id ?? ''),
      text: message.text,
      isBot: message.isBot === true,
    };
  });
  if (safeMessages.some((message) => !message.id || message.id.length > 64)) {
    throw httpError('Identifiant de message invalide', 400);
  }

  const Conversation = getConversationModel(req);
  const saved = await Conversation.findOneAndUpdate(
    { userId: req.user._id, threadId },
    {
      $set: {
        title: typeof title === 'string' ? title.trim().slice(0, 100) || 'Conversation' : 'Conversation',
        messages: safeMessages,
      },
      $setOnInsert: { userId: req.user._id, threadId },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean();

  return sendResponse(res, {
    id: saved.threadId,
    title: saved.title,
    messages: saved.messages,
    date: saved.updatedAt?.toISOString?.() || new Date().toISOString(),
  }, 'Conversation enregistrée');
});

exports.deleteConversation = asyncHandler(async (req, res) => {
  const threadId = String(req.params.threadId || '');
  if (!isValidThreadId(threadId)) throw httpError('Identifiant de conversation invalide', 400);
  const result = await getConversationModel(req).deleteOne({ userId: req.user._id, threadId });
  return sendResponse(res, { deleted: result.deletedCount > 0 }, 'Conversation supprimée');
});

exports.deleteAllConversations = asyncHandler(async (req, res) => {
  const result = await getConversationModel(req).deleteMany({ userId: req.user._id });
  return sendResponse(res, { deletedCount: result.deletedCount || 0 }, 'Historique supprimé');
});
