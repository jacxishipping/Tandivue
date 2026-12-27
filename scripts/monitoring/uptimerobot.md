# UptimeRobot (2-minute checks)

Create two **HTTPS** monitors in [UptimeRobot](https://uptimerobot.com):

| Friendly name | URL | Interval |
|---------------|-----|----------|
| Tandivue Web | `https://tandivue.jacxilabs.com/api/health` | 2 minutes |
| Tandivue Gateway | `https://tandivue-edge.onrender.com/health` | 2 minutes |

Settings for both:

- **Monitor type**: HTTP(s)
- **Keyword** (optional): `"status":"ok"` on gateway, `"status":"ready"` on web
- **Alert contacts**: your email / Slack integration
- **SSL monitoring**: enabled (cert expiry alert ~30 days)

Redundant with on-host cron (`install-ec2-monitoring.sh`); keep both for external vantage and internal probe.