import { isStagingHost } from '@clothing-erp/shared';

describe('isStagingHost', () => {
  it('knows the staging ERP and website', () => {
    expect(isStagingHost('stage.sabihasethnic.com')).toBe(true);
    expect(isStagingHost('stage-shop.sabihasethnic.com')).toBe(true);
    expect(isStagingHost('STAGE.sabihasethnic.com')).toBe(true);
    expect(isStagingHost('stage.localhost')).toBe(true);
  });

  it('never mistakes the live sites, a laptop or the app for staging', () => {
    for (const host of ['erp.sabihasethnic.com', 'shop.sabihasethnic.com', 'sabihasethnic.com', 'localhost', '192.168.1.20', 'backstage.example.com', 'stagecoach.com', '', null, undefined]) {
      expect(isStagingHost(host)).toBe(false);
    }
  });
});
