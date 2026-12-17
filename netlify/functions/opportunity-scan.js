// Runs daily (see the schedule in netlify.toml). Scheduled functions have no public URL.
// Reads bank branch closings and WARN closures, matches them to our sites, and emails
// new matches when RESEND_API_KEY and ALERT_EMAIL_TO are set.
const { runOpportunityScan } = require('../lib/opportunities');

exports.handler = async () => {
    try {
        const result = await runOpportunityScan({ notify: true });
        console.log('Opportunity scan finished:', JSON.stringify(result));
        return { statusCode: 200, body: JSON.stringify(result) };
    } catch (err) {
        console.error('Opportunity scan failed:', err.message);
        return { statusCode: 500, body: JSON.stringify({ error: 'scan_failed' }) };
    }
};
