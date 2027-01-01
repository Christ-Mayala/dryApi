const fs = require('fs');
const path = require('path');

const schema = require('./message.schema');

const projects = fs.readdirSync(path.resolve(__dirname, '../../../dryApp'), {withFileTypes:true})
    .filter(entry => entry.isDirectory() && /^[a-z0-9_-]+$/i.test(entry.name))
    .map(entry => entry.name).sort((a,b) => a.localeCompare(b));

function messages(project) {
    if (!projects.includes(project)) throw new Error('Application inconnue');
    return require('../factories/modelFactory')(project, project + 'SmsGatewayMessage', schema);
}

// Les applications appellent ce service après contrôle des droits et des consentements.
async function enqueueCampaign(project, recipients) {
    const campaignId = require('crypto').randomUUID();
    if (!Array.isArray(recipients) || !recipients.length) throw new Error('Destinataires requis');
    const rows = recipients.map(({phone,message,userId}) => ({
        direction:'outbound', provider:'sim-gateway', status:'queued', phone, message, userId, campaignId
    }));
    await messages(project).insertMany(rows);
    return campaignId;
}

module.exports = { projects, messages, enqueueCampaign };
