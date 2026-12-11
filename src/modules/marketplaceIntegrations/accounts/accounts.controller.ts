import { NextFunction, Request, Response } from 'express';
import { MarketplaceAccountsService } from './accounts.service';
import { MarketplaceChannelParamsSchema, MarketplacePublicationDefaultsSchema } from './schemas/accounts.schema';
import { IdParamsSchema } from '../../../shared/schema/commonSchema';
import { AppError, ErrorNames } from '../../../errors/errorHandler';

export class MarketplaceAccountsController {
    static async getAllegroPublicationOptions(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const options = await MarketplaceAccountsService.getAllegroPublicationOptions(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(options);
        } catch (error) {
            next(error);
        }
    }

    static async getEmagVatRates(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const rates = await MarketplaceAccountsService.getEmagVatRates(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(rates);
        } catch (error) {
            next(error);
        }
    }

    static async getPrestashopTaxRuleGroups(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const groups = await MarketplaceAccountsService.getPrestashopTaxRuleGroups(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(groups);
        } catch (error) {
            next(error);
        }
    }

    static async getPublicationDefaults(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const settings = await MarketplaceAccountsService.getPublicationDefaults(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(settings);
        } catch (error) {
            next(error);
        }
    }

    static async updatePublicationDefaults(req: Request, res: Response, next: NextFunction) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const input = MarketplacePublicationDefaultsSchema.parse(req.body);
            const settings = await MarketplaceAccountsService.updatePublicationDefaults(id, input);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(settings);
        } catch (error) {
            next(error);
        }
    }

    static async checkMarketplaceConnection(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceAccountsService.checkConnection>>>,
        next: NextFunction,
    ) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceAccountsService.checkConnection(id);
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async deleteMarketplaceIntegration(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceAccountsService.deleteIntegration>>>,
        next: NextFunction,
    ) {
        try {
            const { id } = IdParamsSchema.parse(req.params);
            const result = await MarketplaceAccountsService.deleteIntegration(id);
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }

    static async createMarketplaceIntegration(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceAccountsService.createIntegration>>>,
        next: NextFunction,
    ) {
        try {
            const { channel } = MarketplaceChannelParamsSchema.parse(req.params);
            if (channel === 'ALLEGRO') {
                throw new AppError(ErrorNames.BAD_REQUEST, 400, 'Połącz konto przez autoryzację Allegro.');
            }
            res.setHeader('Cache-Control', 'no-store');
            const integration = await MarketplaceAccountsService.createIntegration(channel, req.body);
            res.status(201).json(integration);
        } catch (error) {
            next(error);
        }
    }

    static async getIntegrations(
        req: Request,
        res: Response<Awaited<ReturnType<typeof MarketplaceAccountsService.getIntegrations>>>,
        next: NextFunction,
    ) {
        try {
            const result = await MarketplaceAccountsService.getIntegrations();
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json(result);
        } catch (error) {
            next(error);
        }
    }
}
