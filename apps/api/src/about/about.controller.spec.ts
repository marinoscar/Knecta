import { Test, TestingModule } from '@nestjs/testing';
import { AboutController } from './about.controller';
import { AboutService } from './about.service';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';

describe('AboutController', () => {
  let controller: AboutController;
  let service: { getAbout: jest.Mock };

  beforeEach(async () => {
    service = { getAbout: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AboutController],
      providers: [{ provide: AboutService, useValue: service }],
    }).compile();
    controller = module.get(AboutController);
  });

  it('returns the service result', async () => {
    const about = { api: {}, database: {}, repository: {} };
    service.getAbout.mockResolvedValue(about);
    await expect(controller.getAbout()).resolves.toBe(about);
  });

  it('requires system_settings:read', () => {
    const permissions = Reflect.getMetadata(PERMISSIONS_KEY, AboutController.prototype.getAbout);
    expect(permissions).toEqual([PERMISSIONS.SYSTEM_SETTINGS_READ]);
  });
});
